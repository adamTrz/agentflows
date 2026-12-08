// The environment an agent process starts with (#128, audit F1): an allowlist of the server's variables plus the
// agent's own `env` from agents.json, never the server's whole environment. A prompt-injected step can run what the
// agent runs, so tokens and cloud keys in the user's shell (GH_TOKEN, *_API_KEY, AWS_*) stay out unless agents.json
// names them.

import { homedir } from "node:os";

/** The variables every agent needs to start: where its tools are, whose home it is, and the text settings. */
const BASE = ["PATH", "HOME", "LANG", "TERM"];

/**
 * The few more the supported agents (claude-agent-acp, copilot, codex-acp) need to run and sign in, by why each is
 * here. None is a secret; add one only with its reason. A proxy URL can carry a password, but without it no agent runs.
 */
const PROXY = "the proxy, on networks where an agent reaches its API only through one";
const NEEDED_TO_RUN: Record<string, string> = {
  USER: "Claude Code names its macOS keychain entry after it (else the OS user name)",
  SHELL: "the shell Claude Code's Bash tool runs; with none it says \"No suitable shell found\"",
  TMPDIR: "the user's own temp folder on macOS; without it Node and Codex use the shared /tmp",
  XDG_CONFIG_HOME: "where Claude Code, Copilot and gh keep config and sign-in, when moved",
  XDG_CACHE_HOME: "where Copilot keeps its cache, when moved",
  XDG_RUNTIME_DIR: "the user's runtime folder (Claude Code reads it)",
  DBUS_SESSION_BUS_ADDRESS: "on Linux, the session bus to the keyring that holds Copilot's or Codex's sign-in",
  CLAUDE_CONFIG_DIR: "Claude Code's config folder, which holds its sign-in, when moved",
  CODEX_HOME: "Codex's config folder, which holds its sign-in (auth.json), when moved",
  COPILOT_HOME: "Copilot's config folder, when moved",
  HTTP_PROXY: PROXY,
  HTTPS_PROXY: PROXY,
  ALL_PROXY: PROXY,
  NO_PROXY: "the hosts the proxy skips",
  NODE_EXTRA_CA_CERTS: "a company CA, for Node agents (Claude Code, Copilot)",
  SSL_CERT_FILE: "a company CA, for agents and tools on OpenSSL or rustls (Codex)",
};

/** Every name an agent gets from the server's environment, `LC_*` aside. The four proxy names (NO_PROXY too) also pass in lower case. */
const names = [...BASE, ...Object.keys(NEEDED_TO_RUN)];
const allowed = new Set([...names, ...names.filter((n) => n.endsWith("_PROXY")).map((n) => n.toLowerCase())]);
/** Whether an agent gets this variable from the server's environment. */
export const isAllowed = (name: string) => allowed.has(name) || name.startsWith("LC_");

/** The PATH an agent gets when the server has none, as a LaunchAgent, systemd unit or cron job may start it. */
export const DEFAULT_PATH = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * The agent's environment: the allowlisted variables the server has, then the agent's own `env`, which wins. `spawn`
 * fills in nothing when given an env, so a server started without PATH or HOME gives the agent DEFAULT_PATH and the
 * OS user's home instead.
 */
export function agentEnv(agentsJsonEnv: Record<string, string> | undefined, server: NodeJS.ProcessEnv = process.env, home: () => string = homedir): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(server)) if (value !== undefined && isAllowed(name)) env[name] = value;
  env.PATH ||= DEFAULT_PATH;
  env.HOME ||= home();
  return { ...env, ...agentsJsonEnv };
}

/**
 * Names that are a credential by their ending (GH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY,
 * AWS_SECRET_ACCESS_KEY, AWS_ACCESS_KEY_ID, GOOGLE_APPLICATION_CREDENTIALS, *_PASSWORD, *_PAT): the ones worth naming
 * when an agent fails. Settings such as AWS_REGION or GH_HOST are not named.
 */
const LOOKS_LIKE_CREDENTIAL = /(TOKEN|_KEY|_KEY_ID|SECRET|PASSWORD|CREDENTIALS?|_PAT)$/;
/** Claude Code's provider switches (CLAUDE_CODE_USE_BEDROCK, _VERTEX): settings, but they decide its sign-in, so named after the credentials. */
const PROVIDER_SWITCH = /^CLAUDE_CODE_USE_/;

/** How many withheld names a hint lists before it says how many more. */
const MAX_NAMED = 12;

/** Words an agent's error uses when it is signed out or lacks its shell. Not bare "environment" or "not set", which ordinary config errors use. */
const SOUNDS_LIKE_MISSING_ENV = /\bauth|log ?in|sign(ed)? ?in|credential|api.?key|\btoken\b|unauthori[sz]ed|forbidden|\b40[13]\b|no suitable shell/i;

/** How a hinted message ends, so a message is never hinted twice. */
const HINT_START = " (agents get only an allowlist of the server's environment; ";

/**
 * The names (never values) of the server's variables an agent did not get that may be what it missed, or "" when
 * there are none or the error sounds unrelated. An agent that exits while its session opens gets them whatever it says,
 * since it may die before it can say what it missed.
 */
export function withheldHint(agentId: string, agentsJsonEnv: Record<string, string> | undefined, error: string, opening: boolean, server: NodeJS.ProcessEnv = process.env): string {
  if (error.includes(HINT_START)) return "";
  if (!(opening && error.startsWith("the agent exited")) && !SOUNDS_LIKE_MISSING_ENV.test(error)) return "";
  const withheld = Object.keys(server).filter((n) => server[n] !== undefined && !isAllowed(n) && !(agentsJsonEnv && Object.hasOwn(agentsJsonEnv, n)));
  const names = [...withheld.filter((n) => LOOKS_LIKE_CREDENTIAL.test(n)).sort(), ...withheld.filter((n) => PROVIDER_SWITCH.test(n) && !LOOKS_LIKE_CREDENTIAL.test(n)).sort()];
  if (!names.length) return "";
  const shown = names.length > MAX_NAMED ? `${names.slice(0, MAX_NAMED).join(", ")} and ${names.length - MAX_NAMED} more` : names.join(", ");
  return `${HINT_START}${agentId} did not get ${shown}. If it needs one, add it to "${agentId}".env in agents.json)`;
}

/**
 * A copy of the error, of the same class and with the same fields, with the hint appended to its message; the error
 * itself when there is no hint. The caller's error is never changed, and an already hinted one is returned as is.
 */
export function withWithheldEnvHint<E>(e: E, agentId: string, agentsJsonEnv: Record<string, string> | undefined, opening: boolean): E {
  if (!(e instanceof Error)) return e;
  const hint = withheldHint(agentId, agentsJsonEnv, e.message, opening);
  if (!hint) return e;
  const copy = Object.create(Object.getPrototypeOf(e), Object.getOwnPropertyDescriptors(e)) as Error;
  copy.message = e.message + hint;
  const stack = e.stack;
  if (typeof stack === "string") Object.defineProperty(copy, "stack", { value: stack.replace(e.message, () => copy.message), writable: true, configurable: true });
  return copy as E;
}
