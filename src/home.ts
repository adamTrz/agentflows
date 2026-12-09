// Where agentflows reads its own files (the package, read-only) and writes the user's (one data folder),
// and which repo is the active project. All config reads and writes go through here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Layer } from "./compiler/compile.ts";
import { DEFAULT_RUNTIME_MODE, isRuntimeMode, RUNTIME_MODES, type FlowSource, type RuntimeMode } from "./model/flow.ts";
import type { ProjectDefaults } from "./server/server.ts";

const findPackage = (dir: string): string => {
  if (existsSync(join(dir, "package.json"))) return dir;
  if (dirname(dir) === dir) throw new Error(`No package.json above ${import.meta.dirname}`);
  return findPackage(dirname(dir));
};
/** The installed package, read-only: from `src/` when run from a checkout, from `dist/src/` when installed. */
export const packageDir = findPackage(import.meta.dirname);

export type Home = { dir: string; flowsDir: string; runsDir: string; configFile: string };

export type Config = {
  project?: string;
  defaults?: Record<string, ProjectDefaults>;
  projectDirs?: string[];
  knownProjects?: string[];
  /** The runtime mode of agent nodes that set none (decision 5). */
  runtimeMode?: RuntimeMode;
  /** Per project root, the hash of each `.agentflows/` flow and sim file the user trusted (#165, `src/trust.ts`). */
  trustedProjects?: Record<string, Record<string, string>>;
};

export const defaultHome = (user = homedir()) => join(user, ".agentflows");

// shortcut: worktrees stay in ~/.agentflows/worktrees even with --root, because T3-run workflows only see T3's env; pass the folder into the compiled workflow if a custom root needs its own.
export const worktreesRoot = () => process.env.AGENTFLOWS_WORKTREES ?? join(defaultHome(), "worktrees");

const expandTilde = (path: string, user: string) => (path === "~" ? user : path.startsWith("~/") ? join(user, path.slice(2)) : path);

export function resolveHome(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, user = homedir()) {
  return resolve(expandTilde(flag || env.AGENTFLOWS_HOME || defaultHome(user), user));
}

/** Folders that hold run journals, transcripts and agent env: only their owner may read them. */
export const PRIVATE_DIR = 0o700;

/** Creates the data folder. It starts with no flows of its own: the examples come from the package. */
// shortcut: only folders it creates get 0700; an existing data folder keeps its mode, so `check` warns about a readable agents.json instead.
export function openHome(dir: string): Home {
  const home = { dir, flowsDir: join(dir, "flows"), runsDir: join(dir, "runs"), configFile: join(dir, "config.json") };
  mkdirSync(home.flowsDir, { recursive: true, mode: PRIVATE_DIR });
  mkdirSync(home.runsDir, { recursive: true, mode: PRIVATE_DIR });
  return home;
}

/** Makes the worktrees root 0700 if it is missing, before a runner or the T3 walker (`git worktree add`, umask 0755) creates it. */
export function ensureWorktreesRoot(): string {
  const root = worktreesRoot();
  mkdirSync(root, { recursive: true, mode: PRIVATE_DIR });
  return root;
}

/** The file's permission bits when its group or other users can read it (a 0o044 bit is set); null for a private or missing file. */
export function readableMode(file: string): number | null {
  if (!existsSync(file)) return null;
  const mode = statSync(file).mode & 0o777;
  return mode & 0o044 ? mode : null;
}

const stored = (home: Home): Config => (existsSync(home.configFile) ? JSON.parse(readFileSync(home.configFile, "utf8")) : {});

export function readConfig(home: Home, user = homedir()): Config & { projectDirs: string[] } {
  const config = stored(home);
  const dirs = config.projectDirs ?? [join(user, "Documents", "GitHub")];
  return { ...config, projectDirs: dirs.map((d) => expandTilde(d, user)) };
}

/** The runtime mode of agent nodes that set none, `approval-required` unless config.json names another (#127); a typo is an error, not a silent default. */
export function runtimeModeOf(home: Home): RuntimeMode {
  const mode = stored(home).runtimeMode ?? DEFAULT_RUNTIME_MODE;
  if (!isRuntimeMode(mode)) throw new Error(`${home.configFile}: runtimeMode must be one of ${RUNTIME_MODES.join(", ")}, not ${JSON.stringify(mode)}`);
  return mode;
}

// shortcut: writes the live file in place and reads it with a bare JSON.parse, so a crash mid-write or a hand-edit typo breaks every route that reads config; write to a temp file and rename if that ever happens.
export function writeConfig(home: Home, patch: Partial<Config>) {
  writeFileSync(home.configFile, JSON.stringify({ ...stored(home), ...patch }, null, 2) + "\n");
}

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();
const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));

/** A worktree's main checkout, read from its `.git` file; any other folder is its own. */
export function mainRepo(path: string) {
  const git = join(path, ".git");
  if (!existsSync(git) || statSync(git).isDirectory()) return path;
  const dir = /^gitdir:\s*(.+?)\/\.git\/worktrees\//m.exec(readFileSync(git, "utf8"))?.[1];
  return dir ? resolve(path, dir) : path;
}

/** The git root at or above `from`, as its main checkout when it is a worktree; null outside git. */
export function gitRoot(from: string): string | null {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return mainRepo(dir);
    if (dirname(dir) === dir) return null;
  }
}

/** The repo whose settings and project flows apply to a folder: its git root, or the folder itself outside git. */
export const projectRoot = (folder: string) => gitRoot(folder) ?? resolve(folder);

export const projectFolder = (root: string) => join(root, ".agentflows");
export const projectFile = (root: string) => join(projectFolder(root), "project.json");

/** The data folder can sit where a project folder would (a dotfiles repo at $HOME, or `--root <repo>/.agentflows`); then the repo is no project. */
export const isDataFolder = (root: string, home: Pick<Home, "dir">) => real(projectFolder(root)) === real(home.dir);

/** The project above `from`: its git root, when that has an `.agentflows/` folder that is not the data folder. */
export function findProject(from: string, home: Home): string | null {
  const root = gitRoot(from);
  return root && isDir(projectFolder(root)) && !isDataFolder(root, home) ? root : null;
}

/** A folder named as the project, by `--project` or the picker: refused when missing, relative or the data folder's repo. */
export function checkProject(folder: string, home: Pick<Home, "dir">) {
  const fail = (message: string) => {
    throw Object.assign(new Error(message), { status: 400 });
  };
  if (!folder.startsWith("/") || !isDir(folder)) fail(`The project must be an existing folder, given as an absolute path: ${folder}`);
  if (isDataFolder(projectRoot(folder), home)) fail(`${projectRoot(folder)} holds the agentflows data folder (${home.dir}), so it cannot be a project.`);
  return folder;
}

/** The project `serve` starts on: `--project`, then the folder it runs from, then the last pick, then none. */
export function activeProject(home: Home, { flag, cwd }: { flag?: string; cwd?: string }): string | null {
  if (flag) return checkProject(resolve(flag), home);
  const found = cwd ? findProject(cwd, home) : null;
  if (found) return found;
  const picked = stored(home).project;
  return picked && isDir(picked) && !isDataFolder(projectRoot(picked), home) ? picked : null;
}

/** The project's committed settings, or null when it has no `project.json`. A field that is missing or malformed is left out. */
export function readProject(root: string): Partial<ProjectDefaults> | null {
  const file = projectFile(root);
  if (!existsSync(file)) return null;
  let data: any;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  const tickets = ["none", "azure", "github"].includes(data?.tickets?.kind) ? { kind: data.tickets.kind, url: String(data.tickets.url ?? "") } : undefined;
  const code = typeof data?.code?.url === "string" ? { url: data.code.url } : undefined;
  return { ...(tickets && { tickets }), ...(code && { code }) };
}

/** The gitignored files a run worktree gets from the project, only when `project.json` sets `"copyEnv": true` (#133). */
export const ENV_FILES = [".env", ".env.local"];

/** Whether the project opted in to `ENV_FILES` in its run worktrees. Off when `project.json` is missing, unreadable, or sets anything but `true`. */
export function copiesEnv(root: string) {
  try {
    return JSON.parse(readFileSync(projectFile(root), "utf8"))?.copyEnv === true;
  } catch {
    return false;
  }
}

/** A link without the user name and password a clone URL can carry, so a token never reaches a committed file. Fails closed: when the link does not parse, or still has an `@` after parsing, everything up to its last `@` goes. */
export function withoutCredentials(url: string) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.replace(/^([a-z][a-z0-9+.-]*:\/\/).*@/i, "$1");
  }
  let out = url;
  if (u.username || u.password) {
    u.username = u.password = "";
    out = u.href.replace(/\/$/, url.endsWith("/") ? "/" : "");
  }
  // shortcut: an `@` in a link's path (`/@scope/pkg`) is taken as userinfo too and cut; tell userinfo from path if a real link needs it.
  return out.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^?#]*@/i, "$1");
}

/** A clone URL as the repo's https page: scp-style and `ssh://` remotes become https, Azure DevOps ssh remotes their `_git` page; credentials go. */
export function remoteLink(origin: string) {
  const azure = /^git@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):v3\/([^/]+)\/([^/]+)\/(.+)$/.exec(origin);
  const https = azure
    ? `https://dev.azure.com/${azure[1]}/${azure[2]}/_git/${azure[3]}`
    : origin.replace(/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\//, "https://$1/").replace(/^git@([^:]+):/, "https://$1/");
  return withoutCredentials(https.replace(/\/+$/, "").replace(/\.git$/, ""));
}

// The folder's origin remote as an https page, or null.
const remotes = new Map<string, string | null>();
export function originOf(folder: string) {
  if (!remotes.has(folder)) {
    let origin: string | null = null;
    try {
      origin = execFileSync("git", ["-C", folder, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
    remotes.set(folder, origin && remoteLink(origin));
  }
  return remotes.get(folder) ?? null;
}

/** Writes `.agentflows/project.json`, creating the folder; returns the file written. Links lose any credentials; a `copyEnv` opt-in stays. */
export function writeProject(root: string, data: ProjectDefaults) {
  const file = projectFile(root);
  const copyEnv = copiesEnv(root);
  mkdirSync(dirname(file), { recursive: true });
  const tickets = { ...data.tickets, url: withoutCredentials(data.tickets.url) };
  writeFileSync(file, JSON.stringify({ tickets, code: { url: withoutCredentials(data.code.url) }, ...(copyEnv && { copyEnv }) }, null, 2) + "\n");
  return file;
}

/** Adds a project to `knownProjects`, once. */
export function rememberProject(home: Home, folder: string) {
  const known = stored(home).knownProjects ?? [];
  if (!known.includes(folder)) writeConfig(home, { knownProjects: [...known, folder] });
}

/** Moves a project's old `defaults` entry in `config.json` into its `project.json`, once; never over an existing file. */
export function migrateDefaults(home: Home, folder: string) {
  const defaults = stored(home).defaults ?? {};
  const root = projectRoot(folder);
  const key = [folder, root].find((k) => defaults[k]);
  if (!key || !isDir(folder) || existsSync(projectFile(root))) return;
  writeProject(root, defaults[key]);
  const { [key]: _moved, ...rest } = defaults;
  writeConfig(home, { defaults: rest });
}

/** Where flows are read from, lowest precedence first: the package's examples, the user's own, the project's (which may add ids, never replace them, #129). */
export function flowLayers(home: Home, project: string | null): Layer[] {
  const own = project && projectFolder(projectRoot(project));
  return [
    { dir: join(packageDir, "flows"), source: "built-in" },
    { dir: home.flowsDir, source: "personal" },
    ...(own ? [{ dir: join(own, "flows"), source: "project" as const, sims: join(own, "sims") }] : []),
  ];
}

/** Where a sim script for a flow is: the project's `.agentflows/sims` for a project flow, else the package's `sims/`; a repo never scripts a built-in or personal flow's agents (#129). */
export function simScriptFile(flowId: string, project: string | null, source: FlowSource | undefined) {
  const own = project && source === "project" ? join(projectFolder(projectRoot(project)), "sims", `${flowId}.sim.json`) : null;
  return own && existsSync(own) ? own : join(packageDir, "sims", `${flowId}.sim.json`);
}
