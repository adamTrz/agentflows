// Declared skills (#45): which skills each agent has installed, its skill folders plus its enabled plugins' skills, and
// the warnings `check` and `doctor` give for a declared skill a step's agent lacks, with the command that installs it.
// Nothing here installs anything: it only reads, and builds the command for a person to run.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { stepSkills, type AgentNode, type Flow, type ModelSelection } from "./model/flow.ts";
import type { Issue } from "./model/validate.ts";
import { checkSkills, resolveOne, skillsHere, type AgentConfig, type AgentEntry, type Pick } from "./runner/agents.ts";
import type { Substitutions } from "./runner/substitutions.ts";

/** Each agent's installed skills: name to where it is. A plugin skill is listed as `<plugin>:<skill>` and as `<skill>`. */
export type InstalledSkills = Record<string, Map<string, string>>;

/** Runs a plugin CLI and returns its stdout, or undefined when the command is missing, fails or times out. */
export type RunCli = (command: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined;

/** `claude plugin list` answers in about half a second, Copilot's in about one; ten seconds means it is stuck. */
const CLI_TIMEOUT_MS = 10_000;

export const runCli: RunCli = (command, args, env) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", timeout: CLI_TIMEOUT_MS, env, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};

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
function claudePlugins(userHome: string, env: NodeJS.ProcessEnv, run: RunCli): Plugin[] {
  const listed = parse(run("claude", ["plugin", "list", "--json"], env));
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
function copilotPlugins(userHome: string, env: NodeJS.ProcessEnv, run: RunCli): Plugin[] {
  const base = join(userHome, ".copilot", "installed-plugins");
  const all = dirs(base).flatMap((market) => dirs(join(base, market)).map((name) => ({ market, name, root: join(base, market, name) })));
  const listed = parse(run("copilot", ["plugin", "list", "--json"], env));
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
 * Each agent's installed skills: the skill folders agents.json lists (`skillsHere`) and the skills of its enabled plugins.
 * Each agent's plugin CLI runs once, with the agent's own env over `env`; a missing or failing CLI falls back to its plugin folders.
 */
export function installedSkills(config: AgentConfig, opts: DetectOptions): InstalledSkills {
  const run = opts.run ?? runCli;
  const out = skillsHere(config, opts.userHome, opts.project);
  const byCli = new Map<string, Plugin[]>();
  for (const [id, entry] of Object.entries(config)) {
    const kind = pluginCli(id, entry);
    if (!kind) continue;
    const env = { ...(opts.env ?? process.env), ...entry.env };
    const key = `${kind}\0${env.PATH ?? ""}`;
    if (!byCli.has(key)) byCli.set(key, kind === "claude" ? claudePlugins(opts.userHome, env, run) : copilotPlugins(opts.userHome, env, run));
    for (const plugin of byCli.get(key)!)
      for (const skill of pluginSkillNames(plugin.root, kind, plugin.name)) {
        const where = `plugin ${plugin.name}`;
        out[id].set(`${plugin.name}:${skill}`, where);
        if (!out[id].has(skill)) out[id].set(skill, where);
      }
  }
  return out;
}

/** Only the plain names, as the skill readiness note (decision 9) matches them against prompts. */
export const plainNames = (skills: InstalledSkills): InstalledSkills =>
  Object.fromEntries(Object.entries(skills).map(([id, found]) => [id, new Map([...found].filter(([name]) => !name.includes(":")))]));

/** A declared `pr` matches `pr` in a skill folder or any plugin's `pr`; a declared `mattpocock-skills:pr` matches only that plugin's. */
export const hasSkill = (found: Map<string, string> | undefined, declared: string) => !!found?.has(declared);

/** The plugin that provides a skill, so a missing one has an install command. */
export const MATTPOCOCK_PLUGIN = "mattpocock-skills";
/** The skills plugin mattpocock-skills 1.3.1 lists in its manifest. */
export const MATTPOCOCK_SKILLS = new Set([
  "ask-matt", "code-review", "codebase-design", "diagnosing-bugs", "domain-modeling", "grill-me", "grill-with-docs", "grilling", "handoff", "implement",
  "implement-spec", "improve-codebase-architecture", "pr", "prototype", "research", "retro", "setup-matt-pocock-skills", "tdd", "teach", "to-questionnaire",
  "to-spec", "to-tickets", "triage", "wait-what", "wayfinder", "wizard", "writing-for-agents",
]);

/** Whether agentflows knows where a declared skill comes from. */
export const knownSource = (skill: string) => {
  const at = skill.indexOf(":");
  return at < 0 ? MATTPOCOCK_SKILLS.has(skill) : skill.slice(0, at) === MATTPOCOCK_PLUGIN && MATTPOCOCK_SKILLS.has(skill.slice(at + 1));
};

const CLAUDE_MARKETPLACE = "claude-plugins-official";
const COPILOT_MARKETPLACE = "mattpocock";

/** The marketplaces an agent's plugin CLI knows, or undefined when it can't tell. */
function knownMarketplaces(kind: "claude" | "copilot", env: NodeJS.ProcessEnv, run: RunCli): Set<string> | undefined {
  const listed = parse(run(kind, ["plugin", "marketplace", "list", "--json"], env));
  return listed && new Set(listed.flatMap((m) => (isObj(m) && typeof m.name === "string" ? [m.name] : [])));
}

/**
 * The shell command that installs the mattpocock-skills plugin for an agent: Claude and Copilot through their plugin
 * marketplace (adding the marketplace first when the CLI doesn't know it, or can't say), any other agent through `npx skills`.
 */
export function installCommand(id: string, entry: AgentEntry, opts: { env?: NodeJS.ProcessEnv; run?: RunCli } = {}): string {
  const kind = pluginCli(id, entry);
  if (!kind) return `npx skills@latest add mattpocock/skills -a ${id}`;
  const env = { ...(opts.env ?? process.env), ...entry.env };
  const known = knownMarketplaces(kind, env, opts.run ?? runCli);
  if (kind === "claude") {
    const install = `claude plugin install ${MATTPOCOCK_PLUGIN}@${CLAUDE_MARKETPLACE} --scope user`;
    return known?.has(CLAUDE_MARKETPLACE) ? install : `claude plugin marketplace add anthropics/claude-plugins-official && ${install}`;
  }
  const install = `copilot plugin install ${MATTPOCOCK_PLUGIN}@${COPILOT_MARKETPLACE}`;
  return known?.has(COPILOT_MARKETPLACE) ? install : `copilot plugin marketplace add mattpocock/skills && ${install}`;
}

/** Install commands by agent, each built (and its marketplace list read) once. */
export const commandCache = (config: AgentConfig, opts: { env?: NodeJS.ProcessEnv; run?: RunCli } = {}) => {
  const cache = new Map<string, string>();
  return (id: string) => {
    if (!cache.has(id)) cache.set(id, installCommand(id, config[id], opts));
    return cache.get(id)!;
  };
};

/** The agent steps of a flow and the subflows it runs, each with its flow and model selection. */
function agentSteps(flowId: string, library: Map<string, Flow>, seen = new Set<string>()): { flow: Flow; node: AgentNode; sel: ModelSelection | undefined }[] {
  const flow = library.get(flowId);
  if (!flow || seen.has(flowId)) return [];
  seen.add(flowId);
  return flow.nodes.flatMap((n) => (n.kind === "agent" ? [{ flow, node: n, sel: n.model ?? flow.model }] : n.kind === "subflow" ? agentSteps(n.flow, library, seen) : []));
}

/** What the step does without a missing skill (#45, Adam 2026-12-07: no silent degradation). */
const RUNS_WITHOUT = "The step still runs without it and follows its built-in steps.";

/** The plain name of a skill: `pr` for `mattpocock-skills:pr`. */
const plain = (skill: string) => skill.slice(skill.indexOf(":") + 1);

/**
 * The skill warnings for a flow on the runner, never errors: for each declared skill (`stepSkills`) an agent step's
 * resolved agent doesn't have, a `skill_not_installed` warning with the command that installs it when agentflows knows
 * its source, whether or not another agent has the skill; and the decision-9 note (`checkSkills`'s `skill_missing`)
 * for each skill a prompt names, unless a declared warning already covers that step and skill. A step that resolves to
 * no agent is left to the model checks.
 */
export function checkDeclaredSkills(
  flowId: string,
  library: Map<string, Flow>,
  config: AgentConfig,
  skills: InstalledSkills,
  command: (agent: string) => string,
  pick: Pick = {},
  subs: Substitutions = {},
  /** Also give the decision-9 notes; plain `check` (no `--runner`) gives only the declared-skill warnings. */
  notes = true,
): Issue[] {
  const warnings: Issue[] = [];
  const covered = new Set<string>();
  for (const { flow, node, sel } of agentSteps(flowId, library)) {
    const agent = resolveOne(config, sel, pick, subs)?.agent;
    if (!agent || !Object.hasOwn(config, agent)) continue;
    const owner = flow.id === flowId ? "" : `${flow.id}: `;
    const at = `${owner}nodes[${flow.nodes.indexOf(node)}]`;
    for (const skill of stepSkills(flow, node)) {
      if (hasSkill(skills[agent], skill)) continue;
      covered.add(`${at} ${plain(skill)}`);
      warnings.push({
        code: "skill_not_installed",
        path: node.skills?.includes(skill) ? `${at}.skills` : `${owner}skills`,
        message: `Step "${node.name}" relies on the ${skill} skill, which ${agent} does not have installed. ${
          knownSource(skill) ? `Install it with: ${command(agent)}` : "agentflows knows no install command for it."
        } ${RUNS_WITHOUT}`,
      });
    }
  }
  if (!notes) return warnings;
  const prompts = checkSkills(flowId, library, config, plainNames(skills), pick, subs).filter((n) => {
    const name = n.message.match(/ names the (\S+) skill/)?.[1];
    return !(name && covered.has(`${n.path.replace(/\.prompt$/, "")} ${name}`));
  });
  return [...warnings, ...prompts];
}

/** The declared skills across `flows`, each name once. */
export const declaredSkills = (flows: Iterable<Flow>) =>
  [...new Set([...flows].flatMap((f) => [...(f.skills ?? []), ...f.nodes.flatMap((n) => (n.kind === "agent" ? (n.skills ?? []) : []))]))];
