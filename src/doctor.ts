// The environment preflight (#100): `agentflows doctor`, also run by `serve` before it starts unless --skip-doctor.
// Each check says what it found and, when it warns or fails, the fix. Only failures stop serve.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { commandProblem, type AgentConfig, type AgentEntry } from "./runner/agents.ts";
import { foundNowhere, knownSource, missingSkills, repoFolderOf, shellWord, type SkillsHere } from "./skills.ts";
import { staleReason, webBuildState } from "./web-build.ts";
import { which } from "./which.ts";
import type { Tracker } from "./run-about.ts";
import { TRACKER_NAMES, trackerNeeds, type SetupProbes } from "./tracker-setup.ts";

export type Status = "ok" | "warn" | "fail";
export type Finding = { check: string; status: Status; message: string; fix?: string };

/** The Node major version `engines` asks for. */
export const MIN_NODE = 24;

/** The files Claude Code (and other agents) load from every folder above the one they work in. */
const AGENT_INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md"];

const major = (version: string) => Number(version.replace(/^v/, "").split(".")[0]);

/** `node -v` of the given executable, without its `v`. */
const nodeVersionOf = (file: string) => execFileSync(file, ["-p", "process.versions.node"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim();

/**
 * The Node running agentflows and the `node` first on PATH, both at least MIN_NODE: the agent adapters start with
 * `#!/usr/bin/env node`, so the PATH one is the Node they get even when agentflows itself runs on another.
 */
export function checkNode(env: NodeJS.ProcessEnv, running: string, versionOf: (file: string) => string = nodeVersionOf): Finding {
  const fix = `put Node ${MIN_NODE} first on PATH (for example \`nvm use ${MIN_NODE}\`) and start again from that shell`;
  if (!(major(running) >= MIN_NODE)) return { check: "node", status: "fail", message: `agentflows runs on Node ${running}, below ${MIN_NODE}`, fix };
  const file = which("node", env.PATH);
  if (!file) return { check: "node", status: "fail", message: "no node on PATH, which the agent adapters start with", fix };
  let version: string;
  try {
    version = versionOf(file);
  } catch (e) {
    return { check: "node", status: "fail", message: `${file} did not print its version (${(e as Error).message.split("\n")[0]})`, fix };
  }
  if (!(major(version) >= MIN_NODE)) return { check: "node", status: "fail", message: `node on PATH is ${version} (${file}), below ${MIN_NODE}`, fix };
  return { check: "node", status: "ok", message: `Node ${running}; node on PATH is ${version} (${file})` };
}

/** The agent ids `agents.json` names, or null when there is no such file. */
export function configuredAgentIds(file: string): string[] | null {
  if (!existsSync(file)) return null;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // As in loadAgents: the parser's message quotes the text around the error, which may be an env secret.
    throw new Error(`${file} is not valid JSON`, { cause: e });
  }
  return data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data) : [];
}

/**
 * Each agent's command on the PATH serve will use. An agent `configured` names (agents.json, or --agents) fails when
 * its command is missing. With none configured, every agent in the config is a default: a missing one only warns,
 * and the check fails only when no agent can start.
 */
export function checkAgents(config: AgentConfig, configured: string[] | null, env: NodeJS.ProcessEnv): Finding[] {
  const ids = configured ?? Object.keys(config);
  const findings = ids
    .filter((id) => Object.hasOwn(config, id))
    .map((id): Finding => {
      const entry = config[id];
      const path = entry.env?.PATH ?? env.PATH;
      const problem = commandProblem(id, { ...entry, env: { ...entry.env, PATH: path ?? "" } });
      const check = `agent ${id}`;
      if (!problem) return { check, status: "ok", message: `${entry.command[0]} at ${which(entry.command[0], path)}` };
      const [why, fix] = problem.split(/; (.*)/s);
      // shortcut: commandProblem names the install for the adapters only; copilot's goes here until agents.ts carries it.
      const install = basename(entry.command[0]) === "copilot" ? "install the GitHub Copilot CLI (npm install -g @github/copilot), or give copilot an absolute command in agents.json" : fix;
      return { check, status: configured ? "fail" : "warn", message: why, fix: install ?? problem };
    });
  if (!configured && findings.length && findings.every((f) => f.status !== "ok"))
    findings.push({ check: "agents", status: "fail", message: "none of the default agents can start here", fix: "install one of the agents above, or list the ones you have in agents.json" });
  return findings;
}

/**
 * web/dist against web/src, through #77's stamp. Serve rebuilds a stale build itself, so that only warns; with the
 * rebuild off (AGENTFLOWS_NO_WEB_BUILD=1) the page would stay stale, so it fails.
 */
export function checkWebBuild(packageDir: string, env: NodeJS.ProcessEnv): Finding {
  let state: ReturnType<typeof webBuildState>;
  try {
    state = webBuildState(packageDir);
  } catch (e) {
    state = { kind: "unreadable", error: (e as Error).message };
  }
  if (state.kind === "packaged") return { check: "web build", status: "ok", message: "packaged build" };
  if (state.kind === "fresh") return { check: "web build", status: "ok", message: "web/dist matches web/src" };
  const message = staleReason(state);
  const rebuilds = env.AGENTFLOWS_NO_WEB_BUILD !== "1";
  return { check: "web build", status: rebuilds ? "warn" : "fail", message: rebuilds ? `${message}; serve rebuilds it on start` : message, fix: "npm run build:web" };
}

/** The AGENTS.md or CLAUDE.md files in the folders above `folder` (not in it), which an agent working there would load. */
export function inheritedInstructions(folder: string): string[] {
  const found: string[] = [];
  for (let dir = dirname(resolve(folder)); ; dir = dirname(dir)) {
    for (const name of AGENT_INSTRUCTIONS) if (existsSync(join(dir, name))) found.push(join(dir, name));
    if (dirname(dir) === dir) return found;
  }
}

/** A folder agents work in: the worktrees folder flows make, or a fixture given to `doctor`. */
export type WorkFolder = { path: string; kind: "worktrees" | "fixture" };

/** Fixture and work folders must not sit under a folder whose AGENTS.md or CLAUDE.md the agent would load (#28). */
export function checkFolders(folders: WorkFolder[]): Finding[] {
  return folders.map(({ path, kind }): Finding => {
    const check = `${kind} ${path}`;
    const files = inheritedInstructions(path);
    if (!files.length) return { check, status: "ok", message: "no AGENTS.md or CLAUDE.md above it" };
    return {
      check,
      status: "fail",
      message: `agents working here would load ${files.join(", ")}`,
      fix:
        kind === "worktrees"
          ? "set AGENTFLOWS_WORKTREES to a folder with no AGENTS.md or CLAUDE.md above it (for example under $TMPDIR)"
          : "make the fixture in a folder with no AGENTS.md or CLAUDE.md above it (for example under $TMPDIR)",
    };
  });
}

/** A project doctor reads the ticket tracker of, by its root, with that tracker's kind when `project.json` names one. */
export type TrackedProject = { root: string; tickets?: string };

/**
 * The project serve opens: its tracker's link when `project.json` names one, and `file` when that file is missing,
 * can't be read (`error` holds the code, such as EACCES) or isn't valid JSON (absent: it was read).
 */
export type ActiveProject = TrackedProject & { from: "flag" | "cwd" | "picked"; url?: string; file?: "missing" | "unreadable" | "invalid"; error?: string };

/**
 * What the tracker env check judges: the project serve opens (`--project`, the cwd's, or the last pick), the git root
 * of the cwd when that repo has no `.agentflows/project.json` yet, and the other projects serve knows.
 */
export type TrackerScope = {
  active: ActiveProject | null;
  uninitialized?: string | null;
  others?: TrackedProject[];
  /** config.json, when it is not valid JSON: doctor then knows no last pick and no other projects. */
  configError?: string;
};

/** A config.json that doesn't parse: serve reads it for the picked and known projects, so it fails. The parser's message isn't shown. */
export function checkConfig(scope: TrackerScope): Finding | null {
  if (!scope.configError) return null;
  return {
    check: "config",
    status: "fail",
    message: `${scope.configError} is not valid JSON, so doctor can't read your last picked project or the projects serve knows`,
    fix: `fix the JSON in ${scope.configError}, or move it aside to start with no saved settings`,
  };
}

/**
 * The cwd's repo has no `.agentflows/project.json` and isn't the project serve opens: serve opens another project (or
 * none), which the checks below judge instead. Only warns, since serve can open any picked project (#508); names the
 * `agentflows init` that writes the file. `--project` names the project outright. When the cwd's repo is the project
 * serve opens, checkProject fails on the missing file instead.
 */
export function checkCwdProject(scope: TrackerScope): Finding | null {
  const repo = scope.uninitialized;
  if (!repo || scope.active?.from === "flag" || scope.active?.root === repo) return null;
  const instead = scope.active ? `so doctor judged ${scope.active.root}, the project you picked last` : "so doctor has no project to judge";
  return { check: "project", status: "warn", message: `${repo} is a git repo but not an agentflows project (no .agentflows/project.json), ${instead}`, fix: `run \`agentflows init\` in ${repo} to make it a project, then start again` };
}

/** How each source of the active project is named in a finding. */
const SOURCE: Record<ActiveProject["from"], string> = { flag: "the project --project names", cwd: "the project here", picked: "the project you picked last" };

/**
 * The project serve opens must have run `agentflows init` and have its ticket tracker set up (#511). A missing or
 * unreadable `project.json`, one that names no tracker, or a tracker that lacks what it needs (trackerNeeds) fails,
 * each naming the fix. A complete setup is one ok row; Azure Boards with no `az` on PATH also warns.
 */
export function checkProject(scope: TrackerScope, env: NodeJS.ProcessEnv, probes: SetupProbes = {}): Finding[] {
  const active = scope.active;
  if (!active) return [];
  const { root } = active;
  const named = `${root}, ${SOURCE[active.from]},`;
  const init = `run \`agentflows init\` in ${root}, then start again`;
  if (active.file === "missing") return [{ check: "project", status: "fail", message: `${named} has no .agentflows/project.json, so serve doesn't know its ticket tracker`, fix: init }];
  if (active.file === "unreadable")
    return [{ check: "project", status: "fail", message: `${named} has a .agentflows/project.json that can't be read (${active.error})`, fix: `make ${root}/.agentflows/project.json a file you can read, then start again` }];
  if (active.file === "invalid")
    return [{ check: "project", status: "fail", message: `${named} has a .agentflows/project.json that is not valid JSON`, fix: `fix the JSON in ${root}/.agentflows/project.json, or move it aside and run \`agentflows init\` in ${root}` }];
  if (!active.tickets) return [{ check: "project", status: "fail", message: `${named} names no ticket tracker in .agentflows/project.json`, fix: `run \`agentflows init\` in ${root} to pick one (github, azure or none), then start again` }];
  const tracker = { kind: active.tickets, url: active.url ?? "" } as Tracker;
  const name = TRACKER_NAMES[tracker.kind];
  if (tracker.kind === "none") return [{ check: "tracker", status: "ok", message: `${root} has no ticket tracker (none); flows that read or file tickets can't run there` }];
  const setupEnv = probes.env ?? env;
  // A probe that couldn't tell (an old gh, a timeout) only warns: serve may still be fine.
  const needs = trackerNeeds(tracker, { ...probes, env: setupEnv }, root);
  if (needs.length) return needs.map((n): Finding => ({ check: "tracker", status: n.unsure ? "warn" : "fail", message: `${root} tracks tickets in ${name}, but ${n.missing}`, fix: n.fix }));
  const findings: Finding[] = [{ check: "tracker", status: "ok", message: `${root} tracks tickets in ${name}; ${tracker.kind === "azure" ? "AZURE_DEVOPS_EXT_PAT is set" : "gh is signed in"}` }];
  if (tracker.kind === "azure" && !(probes.has ?? ((cmd: string) => !!which(cmd, setupEnv.PATH)))("az"))
    findings.push({ check: "tracker az", status: "warn", message: "az is not on PATH; flow steps that call az boards will fail", fix: "install the Azure CLI and its azure-devops extension (az extension add --name azure-devops)" });
  return findings;
}

/**
 * An Azure DevOps token in the environment while the active project's tracker is GitHub: a flow's `az` calls would act
 * on Azure with it. Fails only when nothing here needs the token. Serve serves every project it knows, so a known
 * project on Azure Boards, or a cwd repo whose tracker is unknown until `init`, makes it a warning.
 */
export function checkTrackerEnv(scope: TrackerScope, env: NodeJS.ProcessEnv): Finding | null {
  const { active } = scope;
  if (active?.tickets !== "github") return null;
  const check = "tracker env";
  if (!env.AZURE_DEVOPS_EXT_PAT) return { check, status: "ok", message: `${active.root} tracks tickets in GitHub; no AZURE_DEVOPS_EXT_PAT set` };
  const message = `AZURE_DEVOPS_EXT_PAT is set, but ${active.root} tracks tickets in GitHub`;
  const azure = (scope.others ?? []).filter((p) => p.tickets === "azure" && p.root !== active.root).map((p) => p.root);
  const unknown = checkCwdProject(scope) ? scope.uninitialized : null;
  if (!azure.length && !unknown) return { check, status: "fail", message, fix: "unset AZURE_DEVOPS_EXT_PAT in the shell that starts serve" };
  const why = azure.length ? `serve also serves ${azure.join(", ")}, which ${azure.length > 1 ? "track" : "tracks"} tickets in Azure Boards` : `${unknown} may need it once \`agentflows init\` runs there`;
  return { check, status: "warn", message: `${message}; ${why}`, fix: `runs on ${active.root} get the token too; unset it in the shell that starts serve if no project here uses Azure Boards` };
}

/** A folder that holds run journals, transcripts or agent env, which only its owner should be able to open. */
export type OwnerOnlyFolder = { name: string; path: string };

/** Permission bits as the four-digit octal a person reads and passes to chmod, such as `0755`. */
export const octalMode = (mode: number) => (mode & 0o777).toString(8).padStart(4, "0");

/**
 * Folders made before #201 keep their old mode, so a group or other bit may still let others in. Each such folder
 * warns and names the chmod; doctor never changes a mode itself (#237). A folder that doesn't exist yet (ENOENT) is
 * skipped: agentflows makes it at 0700. Any other stat failure, such as EACCES from a parent it can't enter, warns
 * that the mode couldn't be read.
 */
export function checkFolderPermissions(folders: OwnerOnlyFolder[]): Finding[] {
  return folders.flatMap(({ name, path }): Finding[] => {
    const check = `${name} ${path}`;
    let mode: number;
    try {
      mode = statSync(path).mode;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return [];
      return [{ check, status: "warn", message: `could not read its mode (${code ?? (error as Error).message})`, fix: "make sure you can open every folder above it, then run doctor again" }];
    }
    if (!(mode & 0o077)) return [{ check, status: "ok", message: "only you can open it" }];
    return [{ check, status: "warn", message: `mode ${octalMode(mode)} lets group or other users in`, fix: `chmod 700 ${shellWord(path)}` }];
  });
}

/** The agents that can start here: those whose `agent <id>` finding is ok. */
export const startable = (findings: Finding[]) => findings.filter((f) => f.status === "ok" && f.check.startsWith("agent ")).map((f) => f.check.slice("agent ".length));

/** What a declined agent's warning adds: why init and doctor don't offer the install, and how to be asked again. */
export const declinedNote = (id: string, configFile = "config.json") =>
  `you declined installing skills for ${id}, so init and doctor don't offer it; ${askAgainNote(id, configFile)}`;

/** How to be offered a declined agent's install again, worded once for doctor's warning and the offer's reply. */
export const askAgainNote = (id: string, configFile: string) => `remove "${id}" from skills.declined in ${configFile} to be asked again`;

/** The agents config.json says not to offer installs for (`skills.declined`), and that file, which their warning names. */
export type Declined = { agents: string[]; configFile: string };

/** The check name prefix of checkSkillsInstalled's findings: `skills <agent id>`. */
export const SKILLS_CHECK = "skills ";

/** The hint for declared skills no agent has anywhere (#432): commit them to the repo's skill folder. */
const nowhere = (skills: string[], entry: AgentEntry | undefined) => {
  const folder = repoFolderOf(entry);
  return skills.length && folder ? [`${skills.join(", ")} ${skills.length > 1 ? "are" : "is"} in no skill folder here; commit ${skills.length > 1 ? "them" : "it"} to the repo's ${folder} folder so the whole team gets ${skills.length > 1 ? "them" : "it"}`] : [];
};

/**
 * For each agent in `agents`, the declared skills it lacks (#45), each skill once, as `missingSkills` counts them.
 * Only warns: a step whose agent lacks a skill still runs, following its built-in steps. `fix` is the install command;
 * the offer to run it is skills-install.ts's, which `doctor` and `init` make after these findings (serve's doctor never offers).
 */
export function checkSkillsInstalled(declared: string[], here: SkillsHere, agents: string[], declined?: Declined, config?: AgentConfig): Finding[] {
  return agents.map((id): Finding => {
    const check = `${SKILLS_CHECK}${id}`;
    const missing = missingSkills(here.installed[id], declared);
    if (!missing.length) return { check, status: "ok", message: `has the ${missingSkills(undefined, declared).length} skills the flows here declare` };
    const unknown = missing.filter((s) => !knownSource(s, here.provided));
    const command = unknown.length < missing.length ? here.command(id) : undefined;
    const fixes = [
      ...(command ? [command] : []),
      ...(unknown.length ? [`no install command is known for ${unknown.join(", ")}; install them for ${id} yourself`] : []),
      ...nowhere(unknown.filter((s) => foundNowhere(here.installed, s)), config?.[id]),
      ...(declined?.agents.includes(id) ? [declinedNote(id, declined.configFile)] : []),
    ];
    return {
      check,
      status: "warn",
      message: `${id} lacks ${missing.join(", ")}, which the flows here declare; steps on ${id} that rely on them run without them and follow their built-in steps`,
      fix: fixes.join("; "),
    };
  });
}

export type DoctorInput = {
  env: NodeJS.ProcessEnv;
  /** The Node version running agentflows. */
  node: string;
  nodeVersionOf?: (file: string) => string;
  packageDir: string;
  agents: AgentConfig;
  configuredAgents: string[] | null;
  folders: WorkFolder[];
  /** The project serve would open, and the others the tracker env check weighs. */
  projects?: TrackerScope;
  /** The data folder, runs root and worktrees root, checked for loose modes. */
  ownerOnlyFolders?: OwnerOnlyFolder[];
  /** How the active project's tracker setup is checked; tests pass stubs. */
  setup?: SetupProbes;
};

export function doctor(input: DoctorInput): Finding[] {
  const scope = input.projects ?? { active: null };
  const config = checkConfig(scope);
  const cwd = checkCwdProject(scope);
  const project = checkProject(scope, input.env, input.setup);
  const tracker = checkTrackerEnv(scope, input.env);
  return [
    checkNode(input.env, input.node, input.nodeVersionOf),
    ...checkAgents(input.agents, input.configuredAgents, input.env),
    checkWebBuild(input.packageDir, input.env),
    ...checkFolders(input.folders),
    ...checkFolderPermissions(input.ownerOnlyFolders ?? []),
    ...(config ? [config] : []),
    ...(cwd ? [cwd] : []),
    ...project,
    ...(tracker ? [tracker] : []),
  ];
}

export const failed = (findings: Finding[]) => findings.some((f) => f.status === "fail");

/** How `report` prints: in colour, with home paths as `~`, and with a closing count line. */
export type ReportOptions = { color?: boolean; home?: string; summary?: boolean };

/** The widest check column; a longer check name gets a line of its own, with its message under the column. */
const CHECK_WIDTH = 44;

const paint = (on: boolean | undefined, code: string, text: string) => (on ? `\x1b[${code}m${text}\x1b[0m` : text);
const STATUS: Record<Status, { label: string; code: string }> = { ok: { label: "ok", code: "32" }, warn: { label: "WARN", code: "33;1" }, fail: { label: "FAIL", code: "31;1" } };

/**
 * `home` as `~` where it starts a path: at the start, or after a space or `(`. A path inside quotes, or after `=`
 * (`--root=/home/x`), stays whole, since a shell doesn't expand `~` there and the fix must still paste as a working command.
 */
export const tildify = (text: string, home: string | undefined) => {
  if (!home || home === "/") return text;
  const escaped = home.replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(^|[\\s(])${escaped}(?=/|$|[\\s),;:])`, "g"), "$1~");
};

/** `11 ok · 1 warning · 1 failure`, leaving out warnings and failures when there are none. */
export function summary(findings: Finding[], color?: boolean) {
  const count = (status: Status) => findings.filter((f) => f.status === status).length;
  const [ok, warn, fail] = [count("ok"), count("warn"), count("fail")];
  return [
    paint(color, STATUS.ok.code, `${ok} ok`),
    ...(warn ? [paint(color, STATUS.warn.code, `${warn} warning${warn > 1 ? "s" : ""}`)] : []),
    ...(fail ? [paint(color, STATUS.fail.code, `${fail} failure${fail > 1 ? "s" : ""}`)] : []),
  ].join(" · ");
}

/**
 * The findings as aligned columns (status, check, message), each fix on its own line under its message, then
 * optionally the count line. Colour codes only with `color`, which the caller sets from the terminal (`useColor`).
 */
export function report(findings: Finding[], { color, home, summary: withSummary }: ReportOptions = {}) {
  const short = (text: string) => tildify(text, home);
  // The longest check that fits the cap sets the column; a longer one takes its own line, so every message lines up.
  const width = Math.max(0, ...findings.map((f) => short(f.check).length).filter((n) => n <= CHECK_WIDTH));
  const indent = " ".repeat(6 + width + 2);
  const lines = findings.map((f) => {
    const { label, code } = STATUS[f.status];
    const status = paint(color, code, label.padEnd(4));
    const check = short(f.check);
    const line = check.length > width ? `${status}  ${check}\n${indent}${short(f.message)}` : `${status}  ${check.padEnd(width)}  ${short(f.message)}`;
    return f.fix ? `${line}\n${indent}${paint(color, "2", "fix:")} ${short(f.fix)}` : line;
  });
  return [...lines, ...(withSummary ? ["", summary(findings, color)] : [])].join("\n");
}

/**
 * What serve prints before it starts, and whether it starts. On a failure: every finding, the sentence that points at
 * the FAIL lines, then the count line. Otherwise only the warnings, if any, with no count line, since the ok rows are left out.
 */
export function servePreflight(findings: Finding[], options: Omit<ReportOptions, "summary">): { start: boolean; text?: string } {
  if (failed(findings))
    return {
      start: false,
      text: `${report(findings, options)}\n\nagentflows: serve did not start; fix the FAIL lines above, or start it with --skip-doctor (in a checkout: npm run serve -- --skip-doctor).\n${summary(findings, options.color)}`,
    };
  const warnings = findings.filter((f) => f.status === "warn");
  return { start: true, ...(warnings.length && { text: report(warnings, options) }) };
}

/** Colour for a stream: never with NO_COLOR set, always with FORCE_COLOR set (unless `0` or `false`), else only on a TTY. */
export function useColor(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv) {
  if (env.NO_COLOR) return false;
  if (env.FORCE_COLOR !== undefined) return !["0", "false"].includes(env.FORCE_COLOR);
  return !!stream.isTTY && env.TERM !== "dumb";
}
