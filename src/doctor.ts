// The environment preflight (#100): `agentflows doctor`, also run by `serve` before it starts unless --skip-doctor.
// Each check says what it found and, when it warns or fails, the fix. Only failures stop serve.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { commandProblem, type AgentConfig, type AgentEntry } from "./runner/agents.ts";
import { foundNowhere, knownSource, missingSkills, repoFolderOf, shellWord, type SkillsHere } from "./skills.ts";
import { staleReason, webBuildState } from "./web-build.ts";
import { which } from "./which.ts";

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

/** An Azure DevOps token in the environment while the project's tracker is GitHub: a flow's `az` calls would act on Azure with it. */
export function checkTrackerEnv(tickets: string | undefined, env: NodeJS.ProcessEnv): Finding | null {
  if (tickets !== "github") return null;
  if (!env.AZURE_DEVOPS_EXT_PAT) return { check: "tracker env", status: "ok", message: "GitHub tracker, no AZURE_DEVOPS_EXT_PAT set" };
  return { check: "tracker env", status: "fail", message: "AZURE_DEVOPS_EXT_PAT is set, but this project's ticket tracker is GitHub", fix: "unset AZURE_DEVOPS_EXT_PAT in the shell that starts serve" };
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
  /** The active project's ticket tracker kind, when it has one. */
  tickets?: string;
  /** The data folder, runs root and worktrees root, checked for loose modes. */
  ownerOnlyFolders?: OwnerOnlyFolder[];
};

export function doctor(input: DoctorInput): Finding[] {
  const tracker = checkTrackerEnv(input.tickets, input.env);
  return [
    checkNode(input.env, input.node, input.nodeVersionOf),
    ...checkAgents(input.agents, input.configuredAgents, input.env),
    checkWebBuild(input.packageDir, input.env),
    ...checkFolders(input.folders),
    ...checkFolderPermissions(input.ownerOnlyFolders ?? []),
    ...(tracker ? [tracker] : []),
  ];
}

export const failed = (findings: Finding[]) => findings.some((f) => f.status === "fail");

export const report = (findings: Finding[]) =>
  findings.map((f) => `${{ ok: "ok  ", warn: "WARN", fail: "FAIL" }[f.status]}  ${f.check}: ${f.message}${f.fix ? `\n      fix: ${f.fix}` : ""}`).join("\n");
