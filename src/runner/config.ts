// The per-user config.json (decisions 5 and 8): settings that belong to a person, never to a flow or a repo.
// shortcut: read from the agentflows root, as there is no user data folder yet and no Settings screen in v2; move it with the publish-npm thread's user data folder.
import { existsSync, readFileSync } from "node:fs";
import { RUNTIME_MODES, type RuntimeMode } from "./agent.ts";

export type UserConfig = {
  /** The runtime mode of agent nodes that set none. */
  runtimeMode: RuntimeMode;
};

export const DEFAULT_CONFIG: UserConfig = { runtimeMode: "full-access" };

/** The config at `file`, with defaults for what it leaves out; a missing file is all defaults. */
export function readUserConfig(file: string): UserConfig {
  if (!existsSync(file)) return { ...DEFAULT_CONFIG };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  const runtimeMode = raw.runtimeMode ?? DEFAULT_CONFIG.runtimeMode;
  if (!RUNTIME_MODES.includes(runtimeMode as RuntimeMode)) throw new Error(`${file}: runtimeMode must be one of ${RUNTIME_MODES.join(", ")}, not ${JSON.stringify(runtimeMode)}`);
  return { runtimeMode: runtimeMode as RuntimeMode };
}
