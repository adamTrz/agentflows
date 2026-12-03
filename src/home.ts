// Where agentflows reads its own files (the package, read-only) and writes the user's (one data folder).
// All config reads and writes go through here.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isRuntimeMode, RUNTIME_MODES, type RuntimeMode } from "./model/flow.ts";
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
  /** The runtime mode of agent nodes that set none (decision 5). */
  runtimeMode?: RuntimeMode;
};

export const defaultHome = (user = homedir()) => join(user, ".agentflows");

const expandTilde = (path: string, user: string) => (path === "~" ? user : path.startsWith("~/") ? join(user, path.slice(2)) : path);

export function resolveHome(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, user = homedir()) {
  return resolve(expandTilde(flag || env.AGENTFLOWS_HOME || defaultHome(user), user));
}

/** Creates the data folder; a missing flows folder starts with the example flows. */
// shortcut: examples are copied once, so upgrades never refresh them and a copy that fails halfway is never redone; layer the package examples under the user's flows when the per-project library lands.
export function openHome(dir: string): Home {
  const home = { dir, flowsDir: join(dir, "flows"), runsDir: join(dir, "runs"), configFile: join(dir, "config.json") };
  const examples = join(packageDir, "flows");
  if (!existsSync(home.flowsDir)) cpSync(examples, home.flowsDir, { recursive: true, filter: (f) => f === examples || f.endsWith(".flow.json") });
  mkdirSync(home.runsDir, { recursive: true });
  return home;
}

const stored = (home: Home): Config => (existsSync(home.configFile) ? JSON.parse(readFileSync(home.configFile, "utf8")) : {});

export function readConfig(home: Home, user = homedir()): Config & { projectDirs: string[] } {
  const config = stored(home);
  const dirs = config.projectDirs ?? [join(user, "Documents", "GitHub")];
  return { ...config, projectDirs: dirs.map((d) => expandTilde(d, user)) };
}

/** The default runtime mode for runner runs, `full-access` unless config.json names another; a typo is an error, not a silent default. */
export function runtimeModeOf(home: Home): RuntimeMode {
  const mode = stored(home).runtimeMode ?? "full-access";
  if (!isRuntimeMode(mode)) throw new Error(`${home.configFile}: runtimeMode must be one of ${RUNTIME_MODES.join(", ")}, not ${JSON.stringify(mode)}`);
  return mode;
}

// shortcut: writes the live file in place and reads it with a bare JSON.parse, so a crash mid-write or a hand-edit typo breaks every route that reads config; write to a temp file and rename if that ever happens.
export function writeConfig(home: Home, patch: Partial<Config>) {
  writeFileSync(home.configFile, JSON.stringify({ ...stored(home), ...patch }, null, 2) + "\n");
}
