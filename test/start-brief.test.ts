// Starting a run with a hand-off brief from an agent conversation (#394): the brief's checks and escape, where it lands
// (the first step's incoming message, start.json), the start route's checks of `origin`, the CLI's --brief and --detach,
// and the Copilot app's launch_flow with a brief (#395).
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome, type Home } from "../src/home.ts";
import { BRIEF_LIMIT, checkBrief, checkOrigin, conversationOf, framedBrief, parseOrigin } from "../src/model/brief.ts";
import type { RunView } from "../src/model/run.ts";
import { readRun } from "../src/runner/host.ts";
import { readStart } from "../src/runner/runner.ts";
import { StartRefused, startRun, type StartRequest } from "../src/runs/start-run.ts";
import { startServer } from "../src/server/server.ts";
import { hashesOf, trustNeeded, trustProject } from "../src/trust.ts";
import { ActionError, httpClient, makeActions } from "../extensions/copilot/lib.mjs";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = join(import.meta.dirname, "..");
const HEADER = "Hand-off brief from a Claude Code conversation, approved by the person who started this run. It is context for this flow; the steps below say what to do.";

/**
 * A trusted project whose flows are `think`, an agent first step with an immediate sim answer in the project's sims, and
 * `with-message`, which declares an input named message. `pthink`, the same flow as a personal one, is for serve.
 */
function setup() {
  const home: Home = openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));
  const project = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  mkdirSync(join(project, ".agentflows", "flows"), { recursive: true });
  mkdirSync(join(project, ".agentflows", "sims"), { recursive: true });
  const think = {
    format: "agentflows/v1",
    id: "think",
    name: "Think",
    version: 1,
    project: "/tmp",
    inputs: [],
    start: ["t"],
    nodes: [
      { id: "t", kind: "agent", name: "Think", prompt: "Think it over.", exits: [{ id: "done", name: "Done" }] },
      { id: "end", kind: "end", name: "Thought" },
    ],
    edges: [{ from: "t", exit: "done", to: "end" }],
  };
  const withMessage = { ...think, id: "with-message", name: "With message", inputs: [{ id: "message" }] };
  for (const f of [think, withMessage]) writeFileSync(join(project, ".agentflows", "flows", `${f.id}.flow.json`), JSON.stringify(f));
  writeFileSync(join(project, ".agentflows", "sims", "think.sim.json"), JSON.stringify({ agents: { t: [{ exit: "done", message: "Thought it over.", delayMs: 0 }] } }));
  writeFileSync(join(home.flowsDir, "pthink.flow.json"), JSON.stringify({ ...think, id: "pthink" }));
  const library = loadLibrary(flowLayers(home, project));
  trustProject(home, project, hashesOf(trustNeeded(home, project, library, "think")!));
  return { home, project, ctx: { home, library, project } };
}

async function finished(home: Home, runId: string) {
  for (const until = Date.now() + 10_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    const run = readRun(join(home.runsDir, runId))?.run;
    if (run?.endedAt) return run;
  }
  assert.fail(`run ${runId} never ended`);
}
const refusal = async (req: StartRequest, ctx: ReturnType<typeof setup>["ctx"]) => {
  try {
    await startRun(req, ctx);
  } catch (e) {
    assert.ok(e instanceof StartRefused, String(e));
    return e;
  }
  assert.fail("the start was not refused");
};

test("checkBrief writes out control and text-reordering characters (#288), keeps newlines and tabs, and trims", () => {
  assert.equal(checkBrief("  Goal:\r\n\tfix it\x1b[31m and \u202eflip\n"), "Goal:\n\tfix it\\x1b[31m and \\u202eflip");
});

test("checkBrief refuses an empty brief and one over the limit, naming the limit, and never cuts", () => {
  assert.throws(() => checkBrief(""), /^Error: The brief is empty\./);
  assert.throws(() => checkBrief(" \n\t "), /^Error: The brief is empty\./);
  assert.throws(() => checkBrief(3), /^Error: The brief must be text\.$/);
  assert.equal(checkBrief("x".repeat(BRIEF_LIMIT)).length, BRIEF_LIMIT);
  assert.throws(() => checkBrief("x".repeat(BRIEF_LIMIT + 1)), /^Error: The brief is 16,001 characters, over the limit of 16,000\. Shorten it; Flows never cuts a brief\.$/);
  // Characters are code points, so an emoji counts once.
  assert.equal(checkBrief("😀".repeat(BRIEF_LIMIT)).length, BRIEF_LIMIT * 2);
  // The limit holds for the brief as stored and sent: written-out characters count at their written length.
  assert.equal(checkBrief("\u202e".repeat(2666)).length, 15_996);
  assert.throws(() => checkBrief("\u202e".repeat(BRIEF_LIMIT)), /^Error: The brief is 96,000 characters with its control characters written out, over the limit of 16,000\. Shorten it; Flows never cuts a brief\.$/);
});

test("checkOrigin takes { app, sessionId? } with a known app and a one-word session id", () => {
  assert.deepEqual(checkOrigin({ app: "claude-code" }), { app: "claude-code" });
  assert.deepEqual(checkOrigin({ app: "copilot-cli", sessionId: "4f1c-9a:2.b_x" }), { app: "copilot-cli", sessionId: "4f1c-9a:2.b_x" });
  assert.throws(() => checkOrigin("claude-code"), /^Error: origin is \{ app, sessionId\? \}, where app is one of claude-code, claude-desktop, copilot-cli, copilot-app\.$/);
  assert.throws(() => checkOrigin({ app: "cursor" }), /^Error: origin\.app is one of claude-code, claude-desktop, copilot-cli, copilot-app\.$/);
  assert.throws(() => checkOrigin({ app: "claude-code", sessionId: "--dangerous" }), /^Error: origin\.sessionId is the app's session id/);
  assert.throws(() => checkOrigin({ app: "claude-code", sessionId: "a b" }), /^Error: origin\.sessionId/);
  assert.throws(() => checkOrigin({ app: "claude-code", sessionId: "x".repeat(129) }), /^Error: origin\.sessionId/);
  assert.throws(() => checkOrigin({ app: "claude-code", thread: "x" }), /^Error: origin has only app and sessionId, not "thread"\.$/);
  assert.deepEqual(parseOrigin("claude-desktop"), { app: "claude-desktop" });
  assert.deepEqual(parseOrigin("claude-code:abc-123"), { app: "claude-code", sessionId: "abc-123" });
  assert.throws(() => parseOrigin("claude-code:"), /^Error: origin\.sessionId/);
});

test("framedBrief puts the fixed header line first, naming the app, or an agent conversation without an origin", () => {
  assert.equal(framedBrief("Goal: x", { app: "claude-code" }), `${HEADER}\n\nGoal: x`);
  assert.match(framedBrief("Goal: x"), /^Hand-off brief from an agent conversation, approved by/);
  assert.match(framedBrief("Goal: x", { app: "copilot-app" }), /^Hand-off brief from a Copilot app conversation,/);
});

test("a sim run started with a brief gives it, with its header, to the first agent step as its incoming message, and keeps it in start.json", async () => {
  const { home, ctx } = setup();
  const runId = "sim-think-brief";
  const started = await startRun({ flowId: "think", input: {}, engine: "sim", runId, brief: "Goal: ship it.\x1b[0m", origin: { app: "claude-code", sessionId: "s-1" } }, { ...ctx });
  started.child.ref();
  await once(started.child, "exit");
  assert.equal((await finished(home, runId)).status, "completed");
  const framed = `${HEADER}\n\nGoal: ship it.\\x1b[0m`;
  // The agent's prompt as the runner sent it: the step's prompt, then the brief as the incoming message.
  const sent = readFileSync(join(home.runsDir, runId, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const detail = sent.find((e) => e.event === "step_updated" && e.step === "t" && typeof e.set?.detail === "string" && e.set.detail.startsWith("Think it over."))?.set.detail;
  assert.ok(detail?.includes(`## Incoming message\n\n${framed}\n\n## How to finish`), detail);
  const start = readStart(home.runsDir, runId);
  assert.equal(start.brief, "Goal: ship it.\\x1b[0m");
  assert.deepEqual(start.origin, { app: "claude-code", sessionId: "s-1" });
  assert.equal((start.payload as Record<string, string>).message, framed);
});

test("a start without a brief writes no brief or origin and sends no incoming message", async () => {
  const { home, ctx } = setup();
  const runId = "sim-think-plain";
  const started = await startRun({ flowId: "think", input: {}, engine: "sim", runId }, ctx);
  started.child.ref();
  await once(started.child, "exit");
  const start = readStart(home.runsDir, runId);
  assert.equal(start.brief, undefined);
  assert.equal(start.origin, undefined);
  assert.deepEqual(start.payload, {});
});

const refused: { name: string; req: Omit<StartRequest, "engine">; message: RegExp }[] = [
  { name: "an empty brief", req: { flowId: "think", input: {}, brief: "  " }, message: /^The brief is empty\./ },
  { name: "an over-long brief", req: { flowId: "think", input: {}, brief: "x".repeat(BRIEF_LIMIT + 1) }, message: /over the limit of 16,000/ },
  { name: "an origin with no brief", req: { flowId: "think", input: {}, origin: { app: "claude-code" } }, message: /^An origin goes with a brief; this start has no brief\.$/ },
  { name: "an unknown app", req: { flowId: "think", input: {}, brief: "b", origin: { app: "vim" } }, message: /^origin\.app is one of/ },
  { name: "a brief on a flow with a message input", req: { flowId: "with-message", input: {}, brief: "b" }, message: /^with-message takes an input named "message"/ },
  { name: "a brief with a message input given", req: { flowId: "think", input: { message: "m" }, brief: "b" }, message: /^think takes an input named "message"/ },
];
for (const row of refused)
  for (const engine of ["sim", "runner"] as const)
    test(`${engine}: ${row.name} is refused with a 400 and starts no run`, async () => {
      const { home, ctx } = setup();
      const e = await refusal({ ...row.req, engine }, ctx);
      assert.equal(e.refusal.kind, "bad-brief");
      assert.equal(e.status, 400);
      assert.match(e.message, row.message);
      assert.deepEqual(readdirSync(home.runsDir).filter((f) => f !== "plans"), []);
    });

async function serve(t: test.TestContext, home: Home, project?: string) {
  const server = startServer({ workflowsDir: null, t3Cli: null, notify: () => {}, port: 0, token: "test-token", home, ...(project ? { projectFlag: project } : {}) });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  }, { base });
}

test("the start route checks brief and origin, refuses a brief on T3, and the run view carries both", async (t) => {
  const { home } = setup();
  const call = await serve(t, home);
  const bad = async (body: Record<string, unknown>, message: RegExp) => {
    const got = await call<{ error: string }>("POST", "/api/flows/pthink/runs", { mode: "sim", input: {}, ...body });
    assert.equal(got.status, 400, JSON.stringify(got.data));
    assert.match(got.data.error, message);
  };
  await bad({ brief: "b", origin: "claude-code" }, /^origin is \{ app, sessionId\? \}/);
  await bad({ brief: "b", origin: { app: "claude" } }, /^origin\.app is one of claude-code, claude-desktop, copilot-cli, copilot-app\.$/);
  await bad({ brief: "b", origin: { app: "claude-code", sessionId: 7 } }, /^origin\.sessionId/);
  await bad({ origin: { app: "claude-code" } }, /^An origin goes with a brief/);
  await bad({ brief: 42 }, /^The brief must be text\.$/);
  await bad({ brief: "" }, /^The brief is empty\./);
  await bad({ mode: "t3", brief: "b" }, /^A brief starts a run on the Flows runner or the simulator; T3 runs don't take one yet\.$/);
  await bad({ mode: "runner", brief: "x".repeat(BRIEF_LIMIT + 1) }, /over the limit of 16,000/);
  assert.deepEqual(readdirSync(home.runsDir).filter((f) => /^(sim|run)-/.test(f)), []);

  // pthink has no sim script, so its agent step fails; the record is what this checks.
  const started = await call<{ runId: string }>("POST", "/api/flows/pthink/runs", { mode: "sim", input: {}, brief: "Goal: ship it.", origin: { app: "copilot-app" }, startedFrom: "copilot" });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  let view: RunView | undefined;
  for (const until = Date.now() + 5000; !view && Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    const got = await call<RunView>("GET", `/api/runs/${started.data.runId}`);
    if (got.status === 200) view = got.data;
  }
  assert.equal(view?.brief, "Goal: ship it.");
  assert.deepEqual(view?.origin, { app: "copilot-app" });
  assert.equal(view?.startedFrom, "copilot");
  const plain = await call<{ runId: string }>("POST", "/api/flows/pthink/runs", { mode: "sim", input: {} });
  for (const until = Date.now() + 5000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    const got = await call<RunView>("GET", `/api/runs/${plain.data.runId}`);
    if (got.status !== 200) continue;
    assert.equal(got.data.brief, null);
    assert.equal(got.data.origin, null);
    return;
  }
  assert.fail("the plain run never showed");
});

test("the Copilot app's launch_flow with a brief starts a sim run whose first agent step gets it as a Copilot app hand-off (#395)", async (t) => {
  const { home, project } = setup();
  const call = await serve(t, home, project);
  const actions = makeActions(async () => ({ client: httpClient(call.base, fetch, "test-token"), base: call.base }));
  const launch = actions.find((a) => a.name === "launch_flow")!;
  const { runId, mode } = await launch.run({ flowId: "think", input: {}, mode: "sim", brief: "## Goal\nShip it." });
  assert.equal(mode, "sim");
  assert.equal((await finished(home, runId)).status, "completed");
  const framed = "Hand-off brief from a Copilot app conversation, approved by the person who started this run. It is context for this flow; the steps below say what to do.\n\n## Goal\nShip it.";
  const sent = readFileSync(join(home.runsDir, runId, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const detail = sent.find((e) => e.event === "step_updated" && e.step === "t" && typeof e.set?.detail === "string" && e.set.detail.startsWith("Think it over."))?.set.detail;
  assert.ok(detail?.includes(`## Incoming message\n\n${framed}\n\n## How to finish`), detail);
  // The run view the page reads: the origin is what makes it say "Started from a Copilot app conversation".
  const view = (await call<RunView>("GET", `/api/runs/${runId}`)).data;
  assert.deepEqual([view.brief, view.origin, view.startedFrom], ["## Goal\nShip it.", { app: "copilot-app" }, "copilot"]);
  assert.equal(conversationOf(view.origin), "a Copilot app conversation");

  // A refused brief reaches the agent with serve's reason, and starts nothing.
  const before = readdirSync(home.runsDir).length;
  await assert.rejects(launch.run({ flowId: "think", input: {}, mode: "sim", brief: " \n " }), (e: ActionError) => e.code === "rejected" && /^The brief is empty\./.test(e.message));
  await assert.rejects(
    launch.run({ flowId: "think", input: {}, mode: "sim", brief: "x".repeat(BRIEF_LIMIT + 1) }),
    (e: ActionError) => e.code === "rejected" && e.message === "The brief is 16,001 characters, over the limit of 16,000. Shorten it; Flows never cuts a brief.",
  );
  assert.equal(readdirSync(home.runsDir).length, before);
});

/** Runs the CLI with `stdin` piped in; returns its exit code and output. */
const cli = (home: Home, project: string, args: string[], stdin: string) =>
  new Promise<{ code: number; out: string; err: string }>((done) => {
    const child = execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args, "--root", home.dir, "--project", project], { env: { ...process.env, AGENTFLOWS_HOME: home.dir } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: stdout, err: stderr }),
    );
    child.stdin!.end(stdin);
  });

test("sim --brief - reads the brief from stdin, never argv, and --detach prints the run id and its page without the token", async () => {
  const { home, project } = setup();
  writeFileSync(join(home.dir, "server.token"), "secret-token\n", { mode: 0o600 });
  const runId = "sim-think-cli";
  const args = ["sim", "think", "--brief", "-", "--origin", "claude-code:abc-1", "--detach", "--run-id", runId, "--port", "4999"];
  const got = await cli(home, project, args, "Goal: from stdin.\n");
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(got.out.trim().split("\n"), [runId, `http://127.0.0.1:4999/#/run/${runId}`]);
  assert.doesNotMatch(got.out + got.err, /secret-token|token=/);
  assert.ok(!args.some((a) => a.includes("from stdin")));
  // The CLI exited while the run went on; it ends by itself.
  assert.equal((await finished(home, runId)).status, "completed");
  const start = readStart(home.runsDir, runId);
  assert.equal(start.brief, "Goal: from stdin.");
  assert.deepEqual(start.origin, { app: "claude-code", sessionId: "abc-1" });
});

test("start and sim refuse an empty brief file and a bad --origin before anything runs", async () => {
  const { home, project } = setup();
  const file = join(home.dir, "brief.md");
  writeFileSync(file, "\n\n");
  const empty = await cli(home, project, ["sim", "think", "--brief", file, "--detach"], "");
  assert.notEqual(empty.code, 0);
  assert.match(empty.err, /The brief is empty\./);
  writeFileSync(file, "Goal: x");
  const origin = await cli(home, project, ["start", "think", "--brief", file, "--origin", "emacs", "--detach"], "");
  assert.notEqual(origin.code, 0);
  assert.match(origin.err, /origin\.app is one of/);
  const missing = await cli(home, project, ["sim", "think", "--brief", join(home.dir, "nope.md")], "");
  assert.match(missing.err, /Can't read the brief from .*nope\.md/);
  assert.deepEqual(readdirSync(home.runsDir).filter((f) => f !== "plans"), []);
});
