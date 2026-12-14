// Declared skills (#45): which skills each agent has installed, its skill folders plus its enabled plugins' skills, and
// the warnings `check` and `doctor` give for a declared skill a step's agent lacks, with the command that installs it.
// Nothing here installs anything: it only reads, and builds the command for a person to run.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { stepSkills, type AgentNode, type Flow, type ModelSelection } from "./model/flow.ts";
import type { Issue } from "./model/validate.ts";
import { checkSkills, resolveOne, skillsHere, type AgentConfig, type AgentEntry, type Pick } from "./runner/agents.ts";
import type { Substitutions } from "./runner/substitutions.ts";

/** Each agent's installed skills: name to where it is. A plugin skill is listed as `<plugin>:<skill>` and as `<skill>`. */
export type InstalledSkills = Record<string, Map<string, string>>;

/** Runs a plugin CLI and resolves to its stdout, or undefined when the command is missing, fails or times out. */
export type RunCli = (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string | undefined>;

/**
 * `claude plugin list` answers in about half a second, Copilot's in about one; ten seconds means it is stuck. The calls
 * run concurrently, the plugin lists first and then any marketplace lists, so a check waits 20 seconds at worst.
 */
const CLI_TIMEOUT_MS = 10_000;

export const runCli: RunCli = (command, args, env) =>
  new Promise((done) => {
    const child = execFile(command, args, { encoding: "utf8", timeout: CLI_TIMEOUT_MS, env }, (err, stdout) => done(err ? undefined : stdout));
    child.stdin?.end();
  });

/** The plugin CLI an agent's skills come through: by id, else by the command that starts it. Other agents have no plugins here. */
export function pluginCli(id: string, entry: AgentEntry): "claude" | "copilot" | undefined {
  const command = basename(entry.command[0] ?? "");
  if (id === "claude" || command.startsWith("claude")) return "claude";
  if (id === "copilot" || command === "copilot") return "copilot";
  return undefined;
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const dirs = (path: string) => {
  try {
    return readdirSync(path).filter((name) => isDir(join(path, name)));
  } catch {
    return [];
  }
};
const parse = (text: string | undefined): unknown[] | undefined => {
  if (text === undefined) return undefined;
  try {
    const data = JSON.parse(text);
    return Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
};

/** Where each agent looks for a plugin's manifest, first found wins. Copilot reads Claude's too. */
const MANIFESTS = {
  claude: [".claude-plugin/plugin.json"],
  copilot: ["plugin.json", ".plugin/plugin.json", ".github/plugin/plugin.json", ".claude-plugin/plugin.json"],
};

/**
 * The skill names a plugin folder provides. A skill is a folder with a SKILL.md: each folder right under `skills/`, plus
 * each path the manifest's `skills` lists, which is a skill folder or a folder of them (mattpocock-skills lists
 * `./skills/engineering/pr`, and its `skills/misc/*` are not part of the plugin). A plugin with no `skills/` folder
 * and a SKILL.md at its root is one skill named after the plugin.
 */
export function pluginSkillNames(root: string, kind: "claude" | "copilot", plugin: string): string[] {
  const names = new Set<string>();
  const add = (dir: string) => {
    if (existsSync(join(dir, "SKILL.md"))) names.add(basename(dir));
    else for (const sub of dirs(dir)) if (existsSync(join(dir, sub, "SKILL.md"))) names.add(sub);
  };
  const manifest = MANIFESTS[kind].map((m) => readJson(join(root, m))).find(isObj);
  const listed = manifest?.skills;
  for (const path of typeof listed === "string" ? [listed] : Array.isArray(listed) ? listed.filter((p) => typeof p === "string") : []) {
    const dir = resolve(root, path);
    // A manifest path that leaves the plugin folder is not followed.
    if (dir === root || dir.startsWith(`${root}/`)) add(dir);
  }
  const skillsDir = join(root, "skills");
  if (isDir(skillsDir)) for (const sub of dirs(skillsDir)) if (existsSync(join(skillsDir, sub, "SKILL.md"))) names.add(sub);
  if (!isDir(skillsDir) && existsSync(join(root, "SKILL.md"))) names.add(plugin);
  return [...names];
}

type Plugin = { name: string; root: string };

/** Claude's enabled plugins: `claude plugin list --json`, else its plugin files (installed_plugins.json and settings.json). */
async function claudePlugins(userHome: string, env: NodeJS.ProcessEnv, run: RunCli): Promise<Plugin[]> {
  const listed = parse(await run("claude", ["plugin", "list", "--json"], env));
  if (listed)
    return listed.flatMap((p) => (isObj(p) && p.enabled === true && typeof p.id === "string" && typeof p.installPath === "string" ? [{ name: p.id.split("@")[0], root: p.installPath }] : []));
  // No CLI: a plugin counts unless settings.json is readable and doesn't enable it.
  const settings = readJson(join(userHome, ".claude", "settings.json"));
  const enabled = isObj(settings) && isObj(settings.enabledPlugins) ? settings.enabledPlugins : undefined;
  const on = (id: string) => !enabled || enabled[id] === true;
  const base = join(userHome, ".claude", "plugins");
  const installed = readJson(join(base, "installed_plugins.json"));
  if (isObj(installed) && isObj(installed.plugins))
    return Object.entries(installed.plugins).flatMap(([id, installs]) =>
      on(id) && Array.isArray(installs) ? installs.flatMap((i) => (isObj(i) && typeof i.installPath === "string" ? [{ name: id.split("@")[0], root: i.installPath }] : [])) : [],
    );
  // Nothing to say which version is live: take the newest folder of each plugin in the cache.
  const cache = join(base, "cache");
  return dirs(cache).flatMap((market) =>
    dirs(join(cache, market)).flatMap((name) => {
      if (!on(`${name}@${market}`)) return [];
      const versions = dirs(join(cache, market, name)).map((v) => join(cache, market, name, v));
      const newest = versions.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
      return newest ? [{ name, root: newest }] : [];
    }),
  );
}

/**
 * Copilot's enabled plugins: `copilot plugin list --json` (which gives no path; a marketplace plugin lives in
 * `~/.copilot/installed-plugins/<marketplace>/<plugin>`, a direct install under `_direct/`), else every plugin folder there.
 */
async function copilotPlugins(userHome: string, env: NodeJS.ProcessEnv, run: RunCli): Promise<Plugin[]> {
  const listed = parse(await run("copilot", ["plugin", "list", "--json"], env));
  const base = join(userHome, ".copilot", "installed-plugins");
  const all = dirs(base).flatMap((market) => dirs(join(base, market)).map((name) => ({ market, name, root: join(base, market, name) })));
  if (!listed) return all.map(({ market, name, root }) => ({ name: market === "_direct" ? pluginName(root, name) : name, root }));
  return listed.flatMap((p) => {
    if (!isObj(p) || p.enabled !== true || typeof p.name !== "string" || p.source === "builtin") return [];
    const market = typeof p.marketplace === "string" && p.marketplace ? p.marketplace : "_direct";
    const root = market === "_direct" ? all.find((d) => d.market === "_direct" && pluginName(d.root, d.name) === p.name)?.root : join(base, market, p.name);
    return root && isDir(root) ? [{ name: p.name, root }] : [];
  });
}

/** A direct install's folder is named after its source; its manifest names the plugin. */
const pluginName = (root: string, fallback: string) => {
  const manifest = MANIFESTS.copilot.map((m) => readJson(join(root, m))).find(isObj);
  return typeof manifest?.name === "string" ? manifest.name : fallback;
};

export type DetectOptions = { userHome: string; project?: string; env?: NodeJS.ProcessEnv; run?: RunCli };

/**
 * The installed skills of the agents `ids` names (all by default): the skill folders agents.json lists (`skillsHere`)
 * and the skills of their enabled plugins. Each plugin CLI runs once, concurrently, with the agent's own env over `env`;
 * a missing or failing CLI falls back to its plugin folders.
 */
export async function installedSkills(config: AgentConfig, opts: DetectOptions, ids: string[] = Object.keys(config)): Promise<InstalledSkills> {
  const run = opts.run ?? runCli;
  const only = Object.fromEntries(ids.filter((id) => Object.hasOwn(config, id)).map((id) => [id, config[id]]));
  const out = skillsHere(only, opts.userHome, opts.project);
  const byCli = new Map<string, Promise<Plugin[]>>();
  const lists = Object.entries(only).flatMap(([id, entry]) => {
    const kind = pluginCli(id, entry);
    if (!kind) return [];
    const env = { ...(opts.env ?? process.env), ...entry.env };
    const key = `${kind}\0${env.PATH ?? ""}`;
    if (!byCli.has(key)) {
      const plugins = kind === "claude" ? claudePlugins(opts.userHome, env, run) : copilotPlugins(opts.userHome, env, run);
      // The lists are awaited one by one below, so a second rejection would go unhandled while the first one throws.
      plugins.catch(() => {});
      byCli.set(key, plugins);
    }
    return [{ id, kind, plugins: byCli.get(key)! }];
  });
  for (const { id, kind, plugins } of lists)
    for (const plugin of await plugins)
      for (const skill of pluginSkillNames(plugin.root, kind, plugin.name)) {
        const where = `plugin ${plugin.name}`;
        out[id].set(`${plugin.name}:${skill}`, where);
        if (!out[id].has(skill)) out[id].set(skill, where);
      }
  return out;
}

/** Only the plain names, as the skill readiness note (decision 9) matches them against prompts. */
export const plainNames = (skills: InstalledSkills): InstalledSkills =>
  Object.fromEntries(Object.entries(skills).map(([id, found]) => [id, new Map([...found].filter(([name]) => !name.includes(":")))]));

/** A declared `pr` matches `pr` in a skill folder or any plugin's `pr`; a declared `mattpocock-skills:pr` matches only that plugin's. */
export const hasSkill = (found: Map<string, string> | undefined, declared: string) => !!found?.has(declared);

/** The plugin agentflows can install a skill from. */
export const MATTPOCOCK_PLUGIN = "mattpocock-skills";
/** The GitHub repo the plugin and its Copilot marketplace come from. */
export const MATTPOCOCK_REPO = "mattpocock/skills";
/** The skills mattpocock-skills 1.3.1 lists in its manifest: the fallback when no copy of the plugin is on disk. */
export const MATTPOCOCK_SKILLS = [
  "ask-matt", "code-review", "codebase-design", "diagnosing-bugs", "domain-modeling", "grill-me", "grill-with-docs", "grilling", "handoff", "implement",
  "implement-spec", "improve-codebase-architecture", "pr", "prototype", "research", "retro", "setup-matt-pocock-skills", "tdd", "teach", "to-questionnaire",
  "to-spec", "to-tickets", "triage", "wait-what", "wayfinder", "wizard", "writing-for-agents",
];

/**
 * The skills mattpocock-skills provides, from its own manifest when a copy is on disk: an installed copy (any agent's
 * `mattpocock-skills:` skills), else Claude's clone of the mattpocock marketplace; else the 1.3.1 table.
 */
export function mattpocockSkills(installed: InstalledSkills, userHome: string): Set<string> {
  const prefix = `${MATTPOCOCK_PLUGIN}:`;
  const fromInstalled = Object.values(installed).flatMap((found) => [...found.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
  if (fromInstalled.length) return new Set(fromInstalled);
  const clone = pluginSkillNames(join(userHome, ".claude", "plugins", "marketplaces", "mattpocock"), "claude", MATTPOCOCK_PLUGIN);
  return new Set(clone.length ? clone : MATTPOCOCK_SKILLS);
}

/** Whether a declared skill comes from mattpocock-skills, given the skills it provides. */
export const knownSource = (skill: string, provided: Set<string>) => {
  const at = skill.indexOf(":");
  return provided.has(skill.slice(at + 1)) && (at < 0 || skill.slice(0, at) === MATTPOCOCK_PLUGIN);
};

const CLAUDE_MARKETPLACE = "claude-plugins-official";
const COPILOT_MARKETPLACE = "mattpocock";

/**
 * How the mattpocock-skills plugin installs for an agent: each command as argv, run in order. Claude and Copilot go
 * through their plugin marketplace (adding the marketplace first when `plugin marketplace list` doesn't list it, or
 * can't say), so agentflows may run them with consent; any other agent gets the `npx skills` fallback, which copies
 * files and is only printed.
 */
export type InstallPlan = { steps: string[][]; runnable: boolean };

export async function installPlan(id: string, entry: AgentEntry, opts: { env?: NodeJS.ProcessEnv; run?: RunCli } = {}): Promise<InstallPlan> {
  const kind = pluginCli(id, entry);
  if (!kind) return { steps: [["npx", "skills@latest", "add", MATTPOCOCK_REPO, "-a", id]], runnable: false };
  const env = { ...(opts.env ?? process.env), ...entry.env };
  const listed = parse(await (opts.run ?? runCli)(kind, ["plugin", "marketplace", "list", "--json"], env));
  const known = new Set((listed ?? []).flatMap((m) => (isObj(m) && typeof m.name === "string" ? [m.name] : [])));
  if (kind === "claude") {
    const install = ["claude", "plugin", "install", `${MATTPOCOCK_PLUGIN}@${CLAUDE_MARKETPLACE}`, "--scope", "user"];
    return { steps: known.has(CLAUDE_MARKETPLACE) ? [install] : [["claude", "plugin", "marketplace", "add", "anthropics/claude-plugins-official"], install], runnable: true };
  }
  const install = ["copilot", "plugin", "install", `${MATTPOCOCK_PLUGIN}@${COPILOT_MARKETPLACE}`];
  return { steps: known.has(COPILOT_MARKETPLACE) ? [install] : [["copilot", "plugin", "marketplace", "add", MATTPOCOCK_REPO], install], runnable: true };
}

/** A word as a POSIX shell reads it back: bare when it holds only safe characters, else single-quoted (an agent id from agents.json, a path). Doctor's fix lines use it too. */
export const shellWord = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);

/** One step as a shell line that runs exactly its argv. */
export const shellStep = (step: string[]) => step.map(shellWord).join(" ");

/** A plan as one shell line. */
export const shellLine = (plan: InstallPlan) => plan.steps.map(shellStep).join(" && ");

/** The plain name of a skill: `pr` for `mattpocock-skills:pr`. */
const plain = (skill: string) => skill.slice(skill.indexOf(":") + 1);

/**
 * The skills of `declared` an agent lacks, each skill once. A bare name and one plugin's name for it are one skill (`pr`
 * and `mattpocock-skills:pr` both missing warn once, under the first declared); two plugins' skills of the same name are
 * not (`mattpocock-skills:pr` and `acme:pr` both warn).
 */
export function missingSkills(found: Map<string, string> | undefined, declared: Iterable<string>): string[] {
  const kept: { skill: string; pair: boolean }[] = [];
  for (const skill of declared) {
    if (hasSkill(found, skill)) continue;
    const bare = !skill.includes(":");
    const same = kept.find((k) => k.skill === skill || (!k.pair && plain(k.skill) === plain(skill) && bare !== !k.skill.includes(":")));
    if (same) same.pair ||= same.skill !== skill;
    else kept.push({ skill, pair: false });
  }
  return kept.map((k) => k.skill);
}

/** What `check` and `doctor` know about skills here: each detected agent's installed skills, and the commands. */
export type SkillsHere = {
  installed: InstalledSkills;
  /** The skills mattpocock-skills provides (`mattpocockSkills`). */
  provided: Set<string>;
  /** The install command for an agent that lacks a skill with a known source. */
  command: (agent: string) => string | undefined;
  /** That command's steps, for init and doctor's offer to run them. */
  plan: (agent: string) => InstallPlan | undefined;
};

/**
 * Detects the installed skills of the agents `needs` names, then builds the install command (reading the marketplace
 * list) only for the agents that lack a skill agentflows can install. `detect` adds agents to read without needing
 * anything, for the decision-9 note, which compares agents.
 */
export async function detectSkills(config: AgentConfig, needs: Map<string, string[]>, opts: DetectOptions, detect: string[] = []): Promise<SkillsHere> {
  const installed = await installedSkills(config, opts, [...new Set([...needs.keys(), ...detect])]);
  const provided = mattpocockSkills(installed, opts.userHome);
  const ids = [...needs].filter(([id, skills]) => missingSkills(installed[id], skills).some((s) => knownSource(s, provided))).map(([id]) => id);
  const plans = new Map(await Promise.all(ids.map(async (id) => [id, await installPlan(id, config[id], opts)] as const)));
  return { installed, provided, command: (id) => (plans.has(id) ? shellLine(plans.get(id)!) : undefined), plan: (id) => plans.get(id) };
}

/** The agent steps of a flow and the subflows it runs, each with its flow and model selection. */
function agentSteps(flowId: string, library: Map<string, Flow>, seen = new Set<string>()): { flow: Flow; node: AgentNode; sel: ModelSelection | undefined }[] {
  const flow = library.get(flowId);
  if (!flow || seen.has(flowId)) return [];
  seen.add(flowId);
  return flow.nodes.flatMap((n) => (n.kind === "agent" ? [{ flow, node: n, sel: n.model ?? flow.model }] : n.kind === "subflow" ? agentSteps(n.flow, library, seen) : []));
}

/** The skills declared by the steps of `flowIds`, by the agent each step resolves to; a step no agent answers to is left out. */
export function skillNeeds(flowIds: string[], library: Map<string, Flow>, config: AgentConfig, pick: Pick = {}, subs: Substitutions = {}): Map<string, string[]> {
  const needs = new Map<string, Set<string>>();
  for (const flowId of flowIds)
    for (const { flow, node, sel } of agentSteps(flowId, library)) {
      const skills = stepSkills(flow, node);
      const agent = skills.length ? resolveOne(config, sel, pick, subs)?.agent : undefined;
      if (!agent || !Object.hasOwn(config, agent)) continue;
      for (const skill of skills) needs.set(agent, (needs.get(agent) ?? new Set()).add(skill));
    }
  return new Map([...needs].map(([id, skills]) => [id, [...skills]]));
}

/** Whether no agent read here has `skill` anywhere: no skill folder and no plugin. */
export const foundNowhere = (installed: InstalledSkills, skill: string) => !Object.values(installed).some((found) => hasSkill(found, skill));

/** The repo skill folder an agent reads (its first relative one in agents.json), where a committed skill reaches the whole team. */
export const repoFolderOf = (entry: AgentEntry | undefined) => entry?.skills?.find((f) => !f.startsWith("~/") && !f.startsWith("/"));

/**
 * The hint for a declared skill found nowhere (#432): commit it to the repo, since a run's worktree is a checkout of
 * it. Flows never guesses an install source for a skill it doesn't know.
 */
export const commitHint = (entry: AgentEntry | undefined) => {
  const folder = repoFolderOf(entry);
  return folder ? ` Commit it to the repo's ${folder} folder so the whole team gets it.` : "";
};

/** What the step does without a missing skill (#45, Adam 2026-12-07: no silent degradation). */
const RUNS_WITHOUT = "The step still runs without it and follows its built-in steps.";

/**
 * The skill warnings for a flow, never errors: for each declared skill (`stepSkills`) an agent step's resolved agent
 * doesn't have, a `skill_not_installed` warning with the command that installs it when agentflows knows its source,
 * whether or not another agent has the skill (each skill once, as `missingSkills` counts them); and, with `notes`, the
 * decision-9 note (`checkSkills`'s `skill_missing`) for each skill a prompt names, unless a declared warning already
 * covers that step and skill. A step that resolves to no agent is left to the model checks.
 */
export function checkDeclaredSkills(
  flowId: string,
  library: Map<string, Flow>,
  config: AgentConfig,
  here: SkillsHere,
  pick: Pick = {},
  subs: Substitutions = {},
  /** Also give the decision-9 notes; plain `check` (no `--runner`) gives only the declared-skill warnings. */
  notes = true,
): Issue[] {
  const declared: Issue[] = [];
  const named: Issue[] = [];
  const plainInstalled = plainNames(here.installed);
  for (const { flow, node, sel } of agentSteps(flowId, library)) {
    const agent = resolveOne(config, sel, pick, subs)?.agent;
    if (!agent || !Object.hasOwn(config, agent)) continue;
    const owner = flow.id === flowId ? "" : `${flow.id}: `;
    const at = `${owner}nodes[${flow.nodes.indexOf(node)}]`;
    const covered = new Set<string>();
    for (const skill of missingSkills(here.installed[agent], stepSkills(flow, node))) {
      // A declaration says which skill the prompt's name means, so a warning for acme:pr covers the note on "the pr
      // skill": the warning names the skill the step relies on, and another agent's plain pr folder may not be it.
      covered.add(plain(skill));
      const command = knownSource(skill, here.provided) && here.command(agent);
      const hint = !command && foundNowhere(here.installed, skill) ? commitHint(config[agent]) : "";
      declared.push({
        code: "skill_not_installed",
        path: node.skills?.includes(skill) ? `${at}.skills` : `${owner}skills`,
        message: `Step "${node.name}" relies on the ${skill} skill, which ${agent} does not have installed. ${
          command ? `Install it with: ${command}` : `agentflows knows no install command for it.${hint}`
        } ${RUNS_WITHOUT}`,
      });
    }
    if (!notes) continue;
    // The decision-9 note for this step alone, without the skills its declared warnings already cover: checkSkills
    // over a one-step flow, with those names taken out of every agent's list so it never matches them.
    const one = new Map([[flow.id, { ...flow, nodes: [node] }]]);
    const skills = covered.size
      ? Object.fromEntries(Object.entries(plainInstalled).map(([id, found]) => [id, new Map([...found].filter(([name]) => !covered.has(name)))]))
      : plainInstalled;
    for (const note of checkSkills(flow.id, one, config, skills, pick, subs)) named.push({ ...note, path: `${at}.prompt` });
  }
  return [...declared, ...named];
}

/** The declared skills across `flows`, each name once. */
export const declaredSkills = (flows: Iterable<Flow>) =>
  [...new Set([...flows].flatMap((f) => [...(f.skills ?? []), ...f.nodes.flatMap((n) => (n.kind === "agent" ? (n.skills ?? []) : []))]))];
