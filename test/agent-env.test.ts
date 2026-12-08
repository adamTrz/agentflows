import "./git-isolation.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import { acpBackend } from "../src/runner/acp.ts";
import { agentEnv, DEFAULT_PATH, isAllowed, withheldHint, withWithheldEnvHint } from "../src/runner/agent-env.ts";
import { RpcError } from "../src/runner/jsonrpc.ts";
import { makeHost, runDefinition } from "../src/runner/host.ts";

const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });

/** Secrets and other variables a user's shell may hold, none of which an agent should get unless agents.json names it. */
const SHELL_EXTRAS = {
  GH_TOKEN: "gho_secret",
  GITHUB_TOKEN: "ghp_secret",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  OPENAI_API_KEY: "sk-openai-secret",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  NPM_TOKEN: "npm-secret",
  SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
  SOME_APP_SETTING: "x",
  LC_ALL: "en_US.UTF-8",
  https_proxy: "http://proxy.example:3128",
  SHELL: "/bin/zsh",
};

/** Sets `vars` on the server's environment for `body`, then puts it back. */
async function withServerEnv(vars: Record<string, string>, body: () => Promise<void>) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    await body();
  } finally {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

test("an agent's process gets only the allowlisted variables plus its agents.json env, and the step's failure names the ones it did not get", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-agent-env-"));
  const dump = join(dir, "env.json");
  // A fake agent that writes its whole environment to a file, then exits before its session opens.
  const script = `require("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); process.stderr.write("no login"); process.exit(3)`;
  const own = { OPENAI_API_KEY: "from-agents-json", CODEX_FLAG: "1" };
  await withServerEnv(SHELL_EXTRAS, async () => {
    const host = makeHost([]);
    const backend = acpBackend({ id: "dumper", command: [process.execPath, "-e", script], env: own });
    const def = { name: "one", options: { version: 1, payload: Schema.Unknown }, body: () => host.agent("a", { project: dir, brief: "x", returns: RETURNS }) as Effect.Effect<unknown, unknown> };
    const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir: dir, backend }));

    const env: Record<string, string> = JSON.parse(readFileSync(dump, "utf8"));
    // macOS sets __CF_USER_TEXT_ENCODING in every new process itself; it is not passed on.
    const extra = new Set([...Object.keys(own), "__CF_USER_TEXT_ENCODING"]);
    assert.deepEqual(
      Object.keys(env).filter((k) => !isAllowed(k) && !extra.has(k)),
      [],
      "only allowlisted variables and the agent's own env",
    );
    for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "AWS_SECRET_ACCESS_KEY", "NPM_TOKEN", "SSH_AUTH_SOCK", "SOME_APP_SETTING"]) assert.equal(env[k], undefined, `${k} is withheld`);
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.SHELL, "/bin/zsh");
    assert.equal(env.LC_ALL, "en_US.UTF-8");
    assert.equal(env.https_proxy, "http://proxy.example:3128");
    assert.equal(env.OPENAI_API_KEY, "from-agents-json", "agents.json env wins over the server's");
    assert.equal(env.CODEX_FLAG, "1");

    const why = String(detail.steps[0].detail);
    assert.match(why, /the agent exited \(code 3\): no login/);
    assert.match(why, /dumper did not get [^)]*ANTHROPIC_API_KEY/);
    assert.match(why, /add it to "dumper"\.env in agents\.json/);
    assert.doesNotMatch(why, /OPENAI_API_KEY/, "a variable agents.json sets is not named as missing");
    assert.doesNotMatch(why, /SOME_APP_SETTING|SSH_AUTH_SOCK/, "only names that look like sign-in or keys are named");
    assert.doesNotMatch(why, /secret/, "no value is shown");
  });
});

test("agentEnv keeps the base, LC_* and proxy variables, drops the rest, and lets the agent's env win", () => {
  const server = { PATH: "/bin", HOME: "/h", LANG: "C", TERM: "xterm", LC_CTYPE: "UTF-8", NO_PROXY: "localhost", GH_TOKEN: "t", AWS_ACCESS_KEY_ID: "a", UNSET: undefined };
  assert.deepEqual(agentEnv({ TERM: "dumb", GH_TOKEN: "own" }, server), { PATH: "/bin", HOME: "/h", LANG: "C", TERM: "dumb", LC_CTYPE: "UTF-8", NO_PROXY: "localhost", GH_TOKEN: "own" });
  assert.equal(isAllowed("no_proxy"), true, "NO_PROXY passes in lower case like the other proxies");
  assert.equal(isAllowed("NO_PROXY"), true);
});

test("an agent gets a default PATH and the OS user's home when the server has neither", () => {
  assert.deepEqual(agentEnv(undefined, {}, () => "/Users/me"), { PATH: DEFAULT_PATH, HOME: "/Users/me" });
  assert.deepEqual(agentEnv(undefined, { PATH: "", HOME: "" }, () => "/Users/me"), { PATH: DEFAULT_PATH, HOME: "/Users/me" }, "an empty one counts as none");
  assert.deepEqual(agentEnv({ PATH: "/own" }, {}, () => "/Users/me"), { PATH: "/own", HOME: "/Users/me" }, "agents.json still wins");
});

test("a failed turn names withheld variables only when its error sounds like a sign-in or a missing setting", () => {
  const server = { PATH: "/bin", ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_ENTRYPOINT: "cli", EDITOR: "vim" };
  assert.match(withheldHint("claude", undefined, "Invalid API key · Please run /login", false, server), /claude did not get ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN\./);
  assert.equal(withheldHint("claude", undefined, "prompt is too long: 300000 tokens", false, server), "");
  assert.equal(withheldHint("claude", undefined, "the agent exited (code 1)", false, server), "", "a crash mid turn says nothing unless it sounds like the env");
  assert.match(withheldHint("claude", undefined, "the agent exited (code 1)", true, server), /did not get/, "a crash while the session opens names them");
  assert.equal(withheldHint("claude", { ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t" }, "not signed in", true, server), "", "nothing to name when agents.json passes them");
  assert.equal(withheldHint("claude", undefined, "mode not set in session environment", false, server), "", "ordinary config words are not a sign-in");
});

test("the hint names credentials, then provider switches, and never settings such as AWS_REGION or GH_HOST", () => {
  const server = { AWS_REGION: "eu", AWS_PROFILE: "p", GH_HOST: "ghe.example", GITHUB_API_URL: "u", GOOGLE_CLOUD_PROJECT: "g", CLAUDE_CODE_USE_BEDROCK: "1", ZED_API_KEY: "k", AWS_ACCESS_KEY_ID: "a", GH_TOKEN: "t" };
  assert.match(withheldHint("claude", undefined, "not signed in", false, server), /claude did not get AWS_ACCESS_KEY_ID, GH_TOKEN, ZED_API_KEY, CLAUDE_CODE_USE_BEDROCK\./);
});

test("hinting an error returns a hinted copy of the same class, leaves the original alone, and never hints twice", () => {
  const server = { ANTHROPIC_API_KEY: "k" };
  Object.assign(process.env, server);
  try {
    const original = new RpcError(-32000, "Authentication required");
    const hinted = withWithheldEnvHint(original, "claude", undefined, false);
    assert.notEqual(hinted, original);
    assert.equal(original.message, "Authentication required", "the caller's error is not changed");
    assert.ok(hinted instanceof RpcError);
    assert.equal(hinted.code, -32000);
    assert.match(hinted.message, /^Authentication required \(agents get only an allowlist[^]*ANTHROPIC_API_KEY/);
    assert.match(String(hinted.stack), /did not get/);
    const again = withWithheldEnvHint(hinted, "claude", undefined, true);
    assert.equal(again, hinted, "an already hinted error comes back as is");
    assert.equal(again.message.split("did not get").length, 2);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("an agent id with $ patterns stays literal in the hinted message and stack", () => {
  process.env.ANTHROPIC_API_KEY = "k";
  try {
    const hinted = withWithheldEnvHint(new Error("Authentication required"), "a$&b$1", undefined, false);
    assert.match(hinted.message, /a\$&b\$1 did not get ANTHROPIC_API_KEY/);
    assert.ok(String(hinted.stack).includes(hinted.message), "the stack carries the message as is");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});
