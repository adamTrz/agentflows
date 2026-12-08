// The environment an agent process starts with (#128, audit F1): an allowlist of the server's variables plus the
// agent's own `env` from agents.json, never the server's whole environment. A prompt-injected step can run what the
// agent runs, so tokens and cloud keys in the user's shell (GH_TOKEN, *_API_KEY, AWS_*) stay out unless agents.json
// names them.

/** The variables every agent needs to start: where its tools are, whose home it is, and the text settings. */
const BASE = ["PATH", "HOME", "LANG", "TERM"];

/**
 * The few more the supported agents (claude-agent-acp, copilot, codex-acp) need to run and sign in, by why each is
 * here. None is a secret; add one only with its reason. A proxy URL can carry a password, but without it no agent runs.
 */
const PROXY = "the proxy, on networks where an agent reaches its API only through one";
const NEEDED_TO_RUN: Record<string, string> = {
  USER: "Claude Code names its macOS keychain entry after it (else the OS user name)",
  LOGNAME: "the user name, for tools that read it instead of USER",
  SHELL: "the shell Claude Code's Bash tool runs; with none it says \"No suitable shell found\"",
  TMPDIR: "the user's own temp folder on macOS; without it Node and Codex use the shared /tmp",
  TZ: "the time zone",
  XDG_CONFIG_HOME: "where Claude Code, Copilot and gh keep config and sign-in, when moved",
  XDG_DATA_HOME: "where data lives, when moved",
  XDG_CACHE_HOME: "where Copilot keeps its cache, when moved",
  XDG_STATE_HOME: "where state lives, when moved",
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
  SSL_CERT_DIR: "a folder of company CAs",
};

/** Every name an agent gets from the server's environment, `LC_*` aside. Proxies also pass in lower case. */
export const AGENT_ENV_ALLOWLIST: readonly string[] = [...BASE, ...Object.keys(NEEDED_TO_RUN)];

const allowed = new Set([...AGENT_ENV_ALLOWLIST, ...AGENT_ENV_ALLOWLIST.filter((n) => n.endsWith("_PROXY")).map((n) => n.toLowerCase())]);
/** Whether an agent gets this variable from the server's environment. */
export const isAllowed = (name: string) => allowed.has(name) || name.startsWith("LC_");

/** The agent's environment: the allowlisted variables the server has, then the agent's own `env`, which wins. */
export function agentEnv(agentsJsonEnv: Record<string, string> | undefined, server: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(server)) if (value !== undefined && isAllowed(name)) env[name] = value;
  return { ...env, ...agentsJsonEnv };
}

/**
 * Names that look like an agent's sign-in, a key or a cloud setting: the ones worth naming when an agent fails. Not every
 * CLAUDE_CODE_* name, since Claude Code sets many in its own children; only its provider switches.
 */
const LOOKS_LIKE_SIGN_IN = /TOKEN|_KEY|SECRET|PASSWORD|CREDENTIAL|_PAT$|^(ANTHROPIC|OPENAI|CODEX|COPILOT|GH|GITHUB|AWS|GOOGLE|GCLOUD|CLOUDSDK|CLOUD_ML|AZURE|VERTEX)_|^CLAUDE_CODE_USE_/;

/** How many withheld names a hint lists before it says how many more. */
const MAX_NAMED = 12;

/** Words an agent's error uses when it is signed out or misses a setting. */
const SOUNDS_LIKE_MISSING_ENV = /\bauth|log ?in|sign(ed)? ?in|credential|api.?key|\btoken\b|unauthori[sz]ed|forbidden|\b40[13]\b|environment|not set|no suitable shell/i;

/**
 * The names (never values) of the server's variables an agent did not get that may be what it missed, or "" when
 * there are none or the error sounds unrelated. An agent that exits while its session opens gets them whatever it says,
 * since it may die before it can say what it missed.
 */
export function withheldHint(agentId: string, agentsJsonEnv: Record<string, string> | undefined, error: string, opening: boolean, server: NodeJS.ProcessEnv = process.env): string {
  if (!(opening && error.startsWith("the agent exited")) && !SOUNDS_LIKE_MISSING_ENV.test(error)) return "";
  const names = Object.keys(server)
    .filter((n) => server[n] !== undefined && !isAllowed(n) && !(agentsJsonEnv && Object.hasOwn(agentsJsonEnv, n)) && LOOKS_LIKE_SIGN_IN.test(n))
    .sort();
  if (!names.length) return "";
  const shown = names.length > MAX_NAMED ? `${names.slice(0, MAX_NAMED).join(", ")} and ${names.length - MAX_NAMED} more` : names.join(", ");
  return ` (agents get only an allowlist of the server's environment; ${agentId} did not get ${shown}. If it needs one, add it to "${agentId}".env in agents.json)`;
}

/** The error with the hint appended to its message, when there is one. */
export function withWithheldEnvHint<E>(e: E, agentId: string, agentsJsonEnv: Record<string, string> | undefined, opening: boolean): E {
  if (!(e instanceof Error)) return e;
  const hint = withheldHint(agentId, agentsJsonEnv, e.message, opening);
  if (hint) e.message += hint;
  return e;
}
