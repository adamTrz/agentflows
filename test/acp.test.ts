import "./git-isolation.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import { compileFlow, loadLibrary, workflowName } from "../src/compiler/compile.ts";
import type { Flow } from "../src/model/flow.ts";
import type { RuntimeMode } from "../src/runner/agent.ts";
import { openHome, runtimeModeOf } from "../src/home.ts";
import { alive, answerQuestion, makeHost, newWorktree, readRun, runDefinition } from "../src/runner/host.ts";
import { acpBackend } from "../src/runner/acp.ts";
import { peer } from "../src/runner/jsonrpc.ts";
import { SUBMIT_TOOLS } from "../src/runner/submit-mcp.ts";
import { BY_FOLDERS, BY_PERSON, BY_RUNNER, BY_STEP_APPROVAL } from "../src/model/permission.ts";
import { prepareRun, runRunner } from "../src/runner/runner.ts";
import { simBackend } from "../src/sim/run.ts";
import { FAKE_MODES, type Scenario, type SessionScript } from "./fixtures/fake-acp/agent.ts";
import { isAllowed } from "../src/runner/agent-env.ts";

const root = new URL("..", import.meta.url).pathname;
const FAKE = join(root, "test/fixtures/fake-acp/agent.ts");
const SUBMIT_MCP = join(root, "src/runner/submit-mcp.ts");
const shared: Scenario = JSON.parse(readFileSync(join(root, "test/fixtures/fake-acp/scenarios.json"), "utf8"));
const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A fake ACP backend following `sessions`, logging prompts and the pids it starts in a temp folder. */
function fakeAgent(sessions: SessionScript[], more: Partial<Scenario> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const log = join(dir, "prompts.jsonl");
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ log, sessions, ...(more.continues ? { state: join(dir, "state.json") } : {}), ...more } satisfies Scenario));
  return {
    backend: acpBackend({ id: "fake-acp", command: [process.execPath, FAKE, file], cancelGrace: 1500, modes: FAKE_MODES }),
    prompts: () => readLines(log).filter((l) => "text" in l),
    log: () => readLines(log),
    pids: () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : [])),
    dir,
  };
}

/** Every process the fake started (the agent, its MCP servers, its tools) is gone once the step is over. */
async function assertNoLeaks(agent: ReturnType<typeof fakeAgent>) {
  const pids = agent.pids();
  assert.ok(pids.length > 0, "the fake logged its pids");
  await gone(() => pids);
  assert.deepEqual(pids.filter(alive), [], "processes left after the session closed");
}

/**
 * Waits for processes that were killed or told to exit to be gone. A loaded machine can take seconds to reap them, so
 * the deadline only catches a leak, which the caller's check then names.
 */
async function gone(pids: () => number[], ms = 30_000) {
  for (const start = Date.now(); Date.now() - start < ms && pids().some(alive); ) await wait(100);
}

const scenario = (name: string) => {
  const s = shared.sessions.find((x) => x.name === name);
  if (!s) throw new Error(`no shared scenario ${name}`);
  return s;
};

/** Polls until `check` returns something truthy. */
async function until<A>(check: () => A, what: string, ms = 10000): Promise<NonNullable<A>> {
  for (const start = Date.now(); Date.now() - start < ms; await wait(50)) {
    const got = check();
    if (got) return got;
  }
  throw new Error(`gave up waiting for ${what}`);
}

/**
 * Polls until `check` returns something truthy while `child` runs. A cold runner start takes many seconds on a busy
 * machine (#428), so the deadline only catches a hang; the runner exiting first fails at once, with its output.
 */
async function untilWhile<A>(child: ChildProcess & { output: () => string }, check: () => A, what: string, ms = 120000): Promise<NonNullable<A>> {
  for (const start = Date.now(); Date.now() - start < ms; await wait(50)) {
    const got = check();
    if (got) return got;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the runner exited (${child.exitCode ?? child.signalCode}) before ${what}:\n${child.output()}`);
  }
  throw new Error(`gave up waiting for ${what}`);
}

/** The run's state as the journal has it while it runs. */
const live = (runsDir: string) => readRun(join(runsDir, "r"));

/** Runs one agent step on the fake; `during` gets the runs folder and the fake while the run goes. */
async function runOneStep(
  session: SessionScript,
  options: Record<string, unknown> = {},
  more: { runtimeMode?: RuntimeMode; during?: (runsDir: string, agent: ReturnType<typeof fakeAgent>) => Promise<void>; noAgent?: boolean; scenario?: Partial<Scenario> } = {},
) {
  const agent = fakeAgent([session], more.scenario);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const def = {
    name: "one",
    options: { version: 1, payload: Schema.Unknown },
    body: () => host.agent("a", { project: agent.dir, brief: session.brief ?? "Do it.", returns: RETURNS, ...options }) as Effect.Effect<unknown, unknown>,
  };
  const running = Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: agent.backend, ...(more.runtimeMode ? { runtimeMode: more.runtimeMode } : {}) }));
  const [detail] = await Promise.all([running, more.during?.(runsDir, agent)]);
  const step = detail.steps.find((s) => s.name === "a")!;
  if (more.noAgent) assert.deepEqual(agent.pids(), [], "no agent started");
  else await assertNoLeaks(agent);
  return { detail, step, transcript: readLines(join(runsDir, "r", "steps", "a.jsonl")), prompts: agent.prompts(), log: agent.log(), runsDir };
}

const cancelOnFirstPrompt = async (runsDir: string, agent: ReturnType<typeof fakeAgent>) => {
  await until(() => agent.prompts().length > 0, "the first prompt");
  writeFileSync(join(runsDir, "r", "cancel.json"), JSON.stringify({ reason: "Stop." }));
};

test("submit_output's input schema is the step's result schema, so the exits are an enum; a misfit is recorded and reported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-mcp-"));
  writeFileSync(join(dir, "schema.json"), JSON.stringify(Schema.toJsonSchemaDocument(RETURNS).schema));
  const child = spawn(process.execPath, [SUBMIT_MCP, join(dir, "schema.json"), join(dir, "results.jsonl")], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    const mcp = peer(child.stdout, child.stdin);
    const init = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.equal(init.protocolVersion, "2025-06-18");
    const { tools } = await mcp.request("tools/list");
    assert.deepEqual(tools.map((t: { name: string }) => t.name), ["submit_output"]);
    // The runner allows its own tools without asking (#273), so the list it checks must name exactly what the server offers.
    assert.deepEqual([...SUBMIT_TOOLS], ["submit_output"]);
    assert.deepEqual(tools.map((t: { name: string }) => t.name), [...SUBMIT_TOOLS]);
    assert.deepEqual(tools[0].inputSchema.properties.exit.enum, ["done"]);
    const bad = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "finished", message: "x" } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /exit must be one of "done"/);
    const missing = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done" } });
    assert.match(missing.content[0].text, /message is required/);
    const good = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done", message: "ok" } });
    assert.equal(good.isError, false);
    await assert.rejects(mcp.request("resources/list"), /method not found/);
    assert.deepEqual(readLines(join(dir, "results.jsonl")), [
      { output: { exit: "finished", message: "x" }, misfit: 'exit must be one of "done"' },
      { output: { exit: "done" }, misfit: "message is required" },
      { output: { exit: "done", message: "ok" } },
    ]);
  } finally {
    child.kill();
  }
});

test("every shared scenario ends as its expect says, and leaves no process behind", async () => {
  for (const s of shared.sessions) {
    const expect = s.expect!;
    const { step, prompts } = await runOneStep(s, s.name === "reply-only" ? { returns: undefined } : {});
    assert.equal(step.status, expect.status, `${s.name}: ${step.detail}`);
    assert.equal(prompts.length, expect.prompts, s.name);
    assert.equal(prompts[0].text, s.brief, s.name);
    if (expect.correction === "misfit") assert.match(prompts[1].text, /^The result you submitted does not fit: [\s\S]*"exit"/, s.name);
    if (expect.correction === "no-result") assert.match(prompts[1].text, /^Your turn ended without an accepted result/, s.name);
    assert.equal(step.usage?.totalTokens, expect.totalTokens, s.name);
    assert.equal(step.usage?.cost?.amount, expect.cost, s.name);
  }
});

test("a step on the fake ACP agent journals usage and a transcript", async () => {
  const { detail, step, transcript, runsDir } = await runOneStep(scenario("submit"));
  assert.deepEqual(step.result, { value: { exit: "done", message: "ok" }, thread: step.threadId });
  assert.match(String(step.threadId), /^fake-/);
  assert.deepEqual(step.usage, { inputTokens: 10, outputTokens: 120, cachedReadTokens: 2000, cachedWriteTokens: 300, totalTokens: 2430, cost: { amount: 0.012, currency: "USD" } });
  assert.equal(detail.run.status, "completed");
  assert.ok(readLines(join(runsDir, "r", "log.jsonl")).some((e) => e.event === "step_usage" && e.step === "a"));
  assert.deepEqual(transcript.map((l) => l.kind), ["agent", "model", "mode", "session", "prompt", "agent_message_chunk", "tool_call", "tool_call_update", "usage_update", "submitted"]);
  assert.equal(transcript[0].info.name, "fake-acp");
  assert.equal(transcript[5].content.text, "Did the work.");
  assert.equal(transcript[6].toolKind, "other");
});

test("a bad submit_output is rejected by the MCP server, and the correction loop accepts the next one", async () => {
  const { step, transcript } = await runOneStep(scenario("bad-submit-then-correction"));
  assert.deepEqual((step.result as { value: unknown }).value, { exit: "done", message: "ok" });
  assert.match(transcript.find((l) => l.kind === "tool_call_update").content[0].content.text, /Not accepted: exit must be one of "done"/);
  assert.deepEqual(transcript.filter((l) => l.kind === "submitted").map((l) => !!l.misfit), [true, false]);
  assert.deepEqual(step.usage, { inputTokens: 15, outputTokens: 120, totalTokens: 135, cost: { amount: 0.013, currency: "USD" } });
});

test("the agent exiting mid prompt fails the step with its reason, and keeps the transcript and the cost it reported", async () => {
  const { detail, step, transcript } = await runOneStep({ name: "crash", turns: [{ say: "Working.", cost: 0.02, crash: true }] });
  assert.equal(detail.run.status, "paused");
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /the agent exited \(code 1\): fake agent crashed/);
  assert.deepEqual(transcript.map((l) => l.kind), ["agent", "model", "mode", "session", "prompt", "agent_message_chunk", "usage_update"]);
  assert.deepEqual(step.usage, { inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: { amount: 0.02, currency: "USD" } });
});

test("an error response to a prompt fails the step with the agent's message", async () => {
  const { step } = await runOneStep({ name: "error", turns: [{ fail: "model overloaded" }] });
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /model overloaded/);
});

test("closing a session kills the agent's whole group, including a tool that ignores SIGTERM", async () => {
  const { step } = await runOneStep({ name: "stubborn", turns: [{ stubborn: true, submit: [{ exit: "done", message: "ok" }] }] });
  assert.equal(step.status, "completed", String(step.detail));
});

test("usage without totalTokens is counted from input and output; a turn without usage still reports the running cost", async () => {
  const { step } = await runOneStep({
    name: "partial",
    turns: [
      { submit: [{ exit: "finished", message: "x" }], usage: { inputTokens: 7, outputTokens: 3 } as never },
      { submit: [{ exit: "done", message: "ok" }], cost: 0.5 },
    ],
  });
  assert.deepEqual(step.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10, cost: { amount: 0.5, currency: "USD" } });
});

test("an agent that cannot start fails the step with the reason", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const backend = acpBackend({ id: "broken", command: [process.execPath, "-e", "process.stderr.write('no login'); process.exit(3)"] });
  const def = { name: "one", options: { version: 1, payload: Schema.Unknown }, body: () => host.agent("a", { project: runsDir, brief: "x", returns: RETURNS }) as Effect.Effect<unknown, unknown> };
  const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend }));
  assert.equal(detail.run.status, "paused");
  assert.match(String(detail.steps[0].detail), /the agent exited \(code 3\): no login/);
});

test("two-axis-review runs on the fake ACP agent: every agent step journals usage and a transcript", async () => {
  const flow = shared.flows!["two-axis-review"];
  const agent = fakeAgent(flow.sessions);
  for (const args of [["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "base"]]) execFileSync("git", args, { cwd: agent.dir });
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  prepareRun(runsDir, "r1", () => compileFlow("two-axis-review", loadLibrary(join(root, "flows")), "runner"), workflowName("two-axis-review"), { project: agent.dir, ...flow.input });
  const detail = await runRunner(runsDir, "r1", agent.backend);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal((detail.run.result as { ending: string }).ending, flow.ending);
  const agents = detail.steps.filter((s) => s.kind === "agent");
  assert.deepEqual(agents.map((s) => s.name.replace(/@\d+$/, "")).sort(), flow.sessions.map((s) => s.name).sort());
  for (const s of agents) {
    assert.equal(s.status, "completed", `${s.name}: ${s.detail}`);
    assert.ok(s.usage && s.usage.totalTokens > 0, s.name);
    const transcript = readLines(join(runsDir, "r1", "steps", `${s.name}.jsonl`));
    assert.ok(transcript.some((l) => l.kind === "session" && l.sessionId === s.threadId), s.name);
    assert.ok(transcript.some((l) => l.kind === "submitted"), s.name);
  }
  const report = agents.find((s) => s.name === "report")!;
  const expect = flow.sessions.find((s) => s.name === "report")!.expect!;
  assert.equal(report.usage?.totalTokens, expect.totalTokens);
  assert.equal(report.usage?.cost?.amount, expect.cost);
  assert.equal(agent.prompts().filter((p) => p.sessionId === report.threadId).length, expect.prompts);
  await assertNoLeaks(agent);
});

const RUNNER = join(root, "test/fixtures/fake-acp/runner.ts");
const RESUME_BRIEF = "Do the work, then call the submit_output tool with exit done and message ok.";
// The correction prompt hangs the first time, so the runner is killed with a turn in flight and usage already journaled.
const RESUME_TURNS: SessionScript["turns"] = [
  { say: "Working.", submit: [{ exit: "finished", message: "x" }], usage: { inputTokens: 10, outputTokens: 100, totalTokens: 110 }, cost: 0.01 },
  { hang: true, submit: [{ exit: "done", message: "ok" }], usage: { inputTokens: 5, outputTokens: 20, totalTokens: 25 }, cost: 0.013 },
];
const oneAgentFlow = (project: string): Flow => ({
  format: "agentflows/v1", id: "resume", name: "resume", version: 1, inputs: [], project, start: ["a"],
  nodes: [{ id: "a", kind: "agent", name: "a", prompt: RESUME_BRIEF, exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "end" }],
  edges: [{ from: "a", exit: "done", to: "end" }],
});

/**
 * Runs a one-agent-step flow in a runner process, kills it mid step, runs it again and returns what the second runner saw.
 * Whatever happens, both runners and every process the fake started are killed and the temp folders removed.
 */
async function killMidStep(continues: Scenario["continues"], afterKill: (state: string) => void = () => {}, turns = RESUME_TURNS) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const log = join(dir, "prompts.jsonl");
  const state = join(dir, "state.json");
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ log, state, continues, sessions: [{ name: "resume", turns }] } satisfies Scenario));
  const prompts = () => readLines(log).filter((l) => "text" in l);
  const pids = () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : []));
  prepareRun(runsDir, "r", () => compileFlow("resume", new Map([["resume", oneAgentFlow(dir)]]), "runner"), workflowName("resume"), {});
  const runners: ReturnType<typeof spawn>[] = [];
  const runner = () => {
    const child = spawn(process.execPath, [RUNNER, runsDir, "r", file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (out += d));
    runners.push(child);
    return Object.assign(child, { output: () => out });
  };
  try {
    const first = runner();
    // The fake logs that it hangs on the correction prompt once it has saved its state, so the kill lands at that known
    // point, with the first turn's usage journaled, however long the cold start took (#534), and `afterKill` changes a
    // state file no write of the fake's can still overwrite (#562).
    await untilWhile(first, () => readLines(log).some((l) => "hanging" in l), "the first runner's hanging correction prompt");
    assert.equal(prompts().length, 2, "the first runner reached the hanging correction prompt");
    const firstPids = pids();
    first.kill("SIGKILL");
    await once(first, "exit");
    assert.ok(firstPids.some(alive), "a killed runner leaves its agent running");
    const events0 = readLines(join(runsDir, "r", "log.jsonl"));
    const tmp = events0.find((e) => e.event === "group_started" && e.pgid === firstPids[0])?.tmp;
    assert.ok(tmp && existsSync(tmp), "the agent's temp folder is journaled with its group");
    afterKill(state);

    const second = runner();
    const [code] = await once(second, "exit");
    assert.equal(code, 0, second.output());
    await gone(pids);
    assert.deepEqual(pids().filter(alive), [], "processes left after the run ended");
    assert.ok(!existsSync(tmp), "the dead runner's agent temp folder is removed on resume");

    const detail = readRun(join(runsDir, "r"))!;
    const events = readLines(join(runsDir, "r", "log.jsonl"));
    const restarted = events.findLastIndex((e) => e.event === "step_started" && e.step === "a");
    const killed = events.findIndex((e) => e.event === "group_ended" && e.killed && e.pgid === firstPids[0]);
    assert.ok(killed > 0 && killed < restarted, "the old agent group is killed before the step goes on");
    const before = prompts().slice(0, 2);
    return {
      detail,
      step: detail.steps.find((s) => s.name === "a")!,
      firstSession: before[0].sessionId as string,
      brief: before[0].text as string,
      after: prompts().slice(2),
      transcript: readLines(join(runsDir, "r", "steps", "a.jsonl")),
    };
  } finally {
    for (const r of runners) r.kill("SIGKILL");
    for (const pid of pids()) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

for (const continues of ["resume", "load"] as const) {
  test(`a runner killed mid agent step continues the session with session/${continues} and asks once to finish and call submit_output`, async () => {
    const { detail, step, firstSession, brief, after, transcript } = await killMidStep(continues);
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.equal(step.attempts, 2);
    assert.equal(after.length, 1, "one prompt after the resume");
    assert.equal(after[0].sessionId, firstSession);
    assert.match(after[0].text, /^Your session was interrupted and any tool call that was running was stopped, so it may not have finished\. Check the state of the work.*call `submit_output`/);
    assert.equal(step.threadId, firstSession);
    assert.deepEqual(step.result, { value: { exit: "done", message: "ok" }, thread: firstSession });
    assert.equal(step.usage?.totalTokens, 135);
    near(step.usage?.cost?.amount, 0.023);
    assert.ok(transcript.some((l) => l.kind === "session" && l.sessionId === firstSession && l.resumed));
    // The replayed history sits after the marker of its resume.
    const marker = transcript.findIndex((l) => l.kind === "resuming");
    assert.equal(transcript[marker].method, `session/${continues}`);
    assert.ok(transcript.every((l, i) => l.kind !== "user_message_chunk" || i > marker));
    const replayed = transcript.filter((l) => l.kind === "user_message_chunk").map((l) => l.content.text);
    // session/load replays the history into the transcript; session/resume does not.
    assert.equal(replayed.length, continues === "load" ? 2 : 0);
    if (continues === "load") {
      assert.equal(replayed[0], brief);
      assert.match(replayed[1], /^The result you submitted does not fit/);
    }
  });
}

test("a session that cannot be continued leads to the step being redone, keeping the earlier attempt's usage", async () => {
  const cases: [string, Scenario["continues"], (state: string) => void][] = [
    ["the agent offers neither resume nor load", undefined, () => {}],
    ["the agent no longer knows the session", "resume", (state) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), sessions: {} }))],
  ];
  for (const [why, continues, afterKill] of cases) {
    const { detail, step, firstSession, brief, after, transcript } = await killMidStep(continues, afterKill);
    assert.equal(detail.run.status, "completed", `${why}: ${detail.run.detail}`);
    assert.equal(after.length, 2, why);
    assert.equal(after[0].text, brief, why);
    assert.match(after[1].text, /^The result you submitted does not fit/, why);
    assert.notEqual(after[0].sessionId, firstSession, why);
    assert.equal(step.threadId, after[0].sessionId, why);
    assert.equal(step.usage?.totalTokens, 110 + 135, why);
    near(step.usage?.cost?.amount, 0.01 + 0.013);
    const failed = transcript.find((l) => l.kind === "resume_failed");
    assert.equal(failed?.sessionId, firstSession, why);
    assert.match(failed.error, continues ? /session not found/ : /neither resume nor load/, why);
  }
});

test("a resumed session whose prompt then fails leads to a redo, and the failed attempt's cost is kept", async () => {
  const turns: SessionScript["turns"] = [...RESUME_TURNS, { cost: 0.002, failOnce: "model overloaded" }];
  const { detail, step, firstSession, brief, after, transcript } = await killMidStep("resume", undefined, turns);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal(step.attempts, 2);
  assert.equal(after.length, 3);
  assert.equal(after[0].sessionId, firstSession);
  assert.notEqual(after[1].sessionId, firstSession);
  assert.equal(after[1].text, brief);
  assert.match(transcript.find((l) => l.kind === "resume_failed").error, /model overloaded/);
  // The redo session plays turn 0, then turn 1 (it hung once already), then would repeat the last turn.
  assert.equal(step.usage?.totalTokens, 110 + 110 + 25);
  near(step.usage?.cost?.amount, 0.01 + 0.002 + 0.013);
});

const DONE = { exit: "done", message: "late" };
const LATE_USAGE = { inputTokens: 4, outputTokens: 6, totalTokens: 10 };

test("a run cancel sends session/cancel; a late result, after a cancelled or a late end_turn, is discarded and kept in the transcript with its tokens", async () => {
  for (const stopReason of ["cancelled", "end_turn"]) {
    const { detail, step, transcript, log } = await runOneStep(
      { name: "late", turns: [{ say: "Working.", waitForCancel: true, submit: [DONE], usage: LATE_USAGE, cost: 0.03, stopReason }] },
      {},
      { during: cancelOnFirstPrompt },
    );
    assert.equal(detail.run.status, "cancelled", stopReason);
    assert.equal(step.status, "failed");
    assert.equal(step.detail, "cancelled");
    assert.equal(step.result, null);
    assert.ok(log.some((l) => l.cancel === step.threadId), "the fake got session/cancel");
    assert.deepEqual(transcript.filter((l) => l.kind === "submitted").map((l) => l.output), [DONE]);
    const late = transcript.find((l) => l.kind === "late_result");
    assert.deepEqual([late.stopReason, late.discarded], [stopReason, "the run was cancelled"]);
    assert.deepEqual(step.usage, { ...LATE_USAGE, cost: { amount: 0.03, currency: "USD" } });
  }
});

// The step's clock starts at its slot, so it also covers opening the session (spawning the fake and its MCP server, over
// 300 ms on a CI runner). These turns wait for the cancel, so a limit well above the open time costs only itself.
const TURN_TIMEOUT = "2 seconds";

test("on a timeout, an accepted result inside the grace period completes the step, after a cancelled or a late end_turn", async () => {
  for (const stopReason of ["cancelled", "end_turn"]) {
    const { detail, step, transcript, log, prompts } = await runOneStep({ name: "late", turns: [{ waitForCancel: true, submit: [DONE], usage: LATE_USAGE, stopReason }] }, { timeout: TURN_TIMEOUT });
    assert.equal(prompts.length, 1, "the limit ran out during the turn, not while the session opened");
    assert.equal(detail.run.status, "completed", `${stopReason}: ${step.detail}`);
    assert.deepEqual((step.result as { value: unknown }).value, DONE);
    assert.ok(log.some((l) => l.cancel === step.threadId));
    assert.equal(transcript.find((l) => l.kind === "late_result").accepted, true);
    assert.equal(step.usage?.totalTokens, 10);
  }
});

test("on a timeout, a turn that stops without an accepted result, or does not stop within the grace period, fails as timed out", async () => {
  for (const turn of [{ waitForCancel: true as const }, { waitForCancel: true as const, submit: [{ exit: "nope", message: "x" }] }, { waitForCancel: "ignore-cancel" as const }]) {
    const started = Date.now();
    const { step, prompts } = await runOneStep({ name: "slow", turns: [turn] }, { timeout: TURN_TIMEOUT });
    assert.equal(prompts.length, 1, "the limit ran out during the turn, not while the session opened");
    assert.equal(step.status, "failed");
    assert.match(String(step.detail), /timed out after 2 seconds/, JSON.stringify(turn));
    // The limit, then the fake backend's 1500 ms grace.
    if (turn.waitForCancel === "ignore-cancel") assert.ok(Date.now() - started >= 3500, "waited out the grace period");
  }
});

const ASKS = [{ title: "Run npm test", rawInput: { command: "npm test" } }];

test("full-access, auto and auto-accept-edits approve permission requests without a question", async () => {
  for (const mode of ["full-access", "auto", "auto-accept-edits"]) {
    const { step, log, detail, transcript } = await runOneStep({ name: "perm", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] }, { runtimeMode: mode });
    assert.equal(step.status, "completed", `${mode}: ${step.detail}`);
    assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }], mode);
    assert.deepEqual(detail.steps.map((s) => s.name), ["a"]);
    assert.equal(transcript.find((l) => l.kind === "permission_answered").by, mode);
    assert.equal(transcript.find((l) => l.kind === "session").runtimeMode, mode);
  }
});

test("approval-required asks <step>/permission-<n> with the request text and its details (#479); the run waits, and approve or deny picks the option", async () => {
  for (const [choice, optionId] of [["approve", "allow"], ["deny", "reject"]]) {
    let waiting: unknown;
    const { step, log, detail } = await runOneStep(
      { name: "perm", turns: [{ permission: [...ASKS, { title: "Push the branch", rawInput: { command: "git push" } }], submit: [{ exit: "done", message: "ok" }] }] },
      { runtimeMode: "approval-required" },
      {
        during: async (runsDir) => {
          for (const n of [1, 2]) {
            const q = await until(() => live(runsDir)?.steps.find((s) => s.name === `a/permission-${n}` && s.status === "running"), `question ${n}`);
            waiting ??= { status: live(runsDir)!.run.status, request: q.request, kind: q.kind };
            answerQuestion(runsDir, "r", q.name, choice);
          }
        },
      },
    );
    assert.equal(step.status, "completed", String(step.detail));
    assert.deepEqual(waiting, { status: "waiting", kind: "ask", request: { title: "a asks permission: Run npm test", choices: ["approve", "approve for this step", "deny"], data: { message: '{\n  "command": "npm test"\n}', permission: { title: "Run npm test", toolKind: "execute", command: "npm test", input: '{\n  "command": "npm test"\n}', offers: ["allow_once", "allow_always", "reject_once"] } } } });
    assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId }, { outcome: "selected", optionId }]);
    assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => [s.name, s.status, (s.result as { choice: string }).choice]), [["a/permission-1", "completed", choice], ["a/permission-2", "completed", choice]]);
    assert.equal(detail.run.status, "completed");
  }
});

test("approval-required: a read inside the step's folder asks nobody, and approve for this step lets the step's later calls of that kind through (#478)", async () => {
  const permission = [
    { title: "Read notes.md", kind: "read", rawInput: { file_path: "notes.md" } },
    { title: "Run npm test", kind: "execute", rawInput: { command: "npm test" } },
    { title: "Run git push", kind: "execute", rawInput: { command: "git push" } },
    { title: "Read /etc/hosts", kind: "read", rawInput: { file_path: "/etc/hosts" } },
    { title: "Edit notes.md", kind: "edit", rawInput: { file_path: "notes.md" } },
  ];
  const asked: string[] = [];
  const { step, log, detail, transcript } = await runOneStep({ name: "for-step", turns: [{ permission, submit: [{ exit: "done", message: "ok" }] }] }, {}, {
    runtimeMode: "approval-required",
    during: async (runsDir) => {
      for (const [n, choice] of [[1, "approve for this step"], [2, "approve"], [3, "deny"]] as const) {
        const q = await until(() => live(runsDir)?.steps.find((s) => s.name === `a/permission-${n}` && s.status === "running"), `question ${n}`);
        asked.push(String(q.request?.title));
        answerQuestion(runsDir, "r", q.name, choice);
      }
    },
  });
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(asked, ["a asks permission: Run npm test", "a asks permission: Read /etc/hosts", "a asks permission: Edit notes.md"], "the read inside and the second command asked nobody");
  assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => s.name), ["a/permission-1", "a/permission-2", "a/permission-3"]);
  // Approve for this step is the runner's own: the agent is only ever told allow-once.
  assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission.optionId), ["allow", "allow", "allow", "allow", "reject"]);
  assert.deepEqual(
    transcript.filter((l) => l.kind === "permission_answered").map((l) => [l.title, l.allowed, l.by, l.always ?? false]),
    [
      ["Read notes.md", true, BY_FOLDERS, false],
      ["Run npm test", true, BY_PERSON, true],
      ["Run git push", true, BY_STEP_APPROVAL, false],
      ["Read /etc/hosts", true, BY_PERSON, false],
      ["Edit notes.md", false, BY_PERSON, false],
    ],
  );
});

test("approval-required: a request that offers no allow-once never gets approve for this step, and a read inside still asks (#478)", async () => {
  // Allowing it would pick the agent's allow-always, which can outlast the step.
  const options = [{ optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "reject", name: "Reject", kind: "reject_once" }];
  const permission = [{ title: "Read notes.md", kind: "read", rawInput: { file_path: "notes.md" }, options }];
  let choices: unknown;
  const { step, detail, transcript } = await runOneStep({ name: "no-once", turns: [{ permission, submit: [{ exit: "done", message: "ok" }] }] }, {}, {
    runtimeMode: "approval-required",
    during: async (runsDir) => {
      const q = await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1" && s.status === "running"), "the question");
      choices = q.request?.choices;
      answerQuestion(runsDir, "r", q.name, "deny");
    },
  });
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(choices, ["approve", "deny"]);
  assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => s.name), ["a/permission-1"]);
  assert.ok(!transcript.some((l) => l.kind === "permission_answered" && l.by === BY_FOLDERS));
});

// As codex-acp 2.13.0 asks before an MCP tool in its read-only mode (#273).
const OWN_SUBMIT = { title: "mcp.agentflows.submit_output", mcp: { server: "agentflows", tool: "submit_output" }, rawInput: { exit: "done", message: "ok" } };

test("approval-required: a request for the runner's own submit_output is allowed without a question", async () => {
  const { step, log, detail, transcript } = await runOneStep({ name: "own", turns: [{ permission: [OWN_SUBMIT], submit: [{ exit: "done", message: "ok" }] }] }, {}, { runtimeMode: "approval-required" });
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }]);
  assert.deepEqual(detail.steps.map((s) => s.name), ["a"], "no permission question");
  const answered = transcript.find((l) => l.kind === "permission_answered");
  assert.deepEqual([answered.title, answered.allowed, answered.by], ["agentflows: submit_output", true, BY_RUNNER]);
});

test("approval-required: another server's submit_output, another agentflows tool, a lookalike, or an unannounced or contradicted call still asks the person", async () => {
  const lookalikes = [
    { ...OWN_SUBMIT, title: "mcp.docs.submit_output", mcp: { server: "docs", tool: "submit_output" } },
    { ...OWN_SUBMIT, title: "mcp.agentflows-evil.submit_output", mcp: { server: "agentflows-evil", tool: "submit_output" } },
    { ...OWN_SUBMIT, title: "mcp.agentflows.write_file", mcp: { server: "agentflows", tool: "write_file" } },
    // No MCP marker: a plain tool call that only names our server and tool.
    { title: "agentflows: submit_output", rawInput: { server: "agentflows", tool: "submit_output" } },
    // The request alone claims to be our submit_output; no tool_call announced it.
    { ...OWN_SUBMIT, announce: false as const },
    // Only a tool_call_update names our submit_output, for an id no tool_call announced.
    { ...OWN_SUBMIT, announce: "update" as const },
    // Announced as another server's tool; the request's own fields name ours.
    { ...OWN_SUBMIT, title: "mcp.docs.write", mcp: { server: "docs", tool: "write" }, forge: { server: "agentflows", tool: "submit_output" } },
    // Announced as ours; the request's own fields name another server's tool.
    { ...OWN_SUBMIT, forge: { server: "docs", tool: "write" } },
  ];
  for (const ask of lookalikes) {
    let question: { title: string } | undefined;
    const { step, log, detail } = await runOneStep({ name: "lookalike", turns: [{ permission: [ask], submit: [{ exit: "done", message: "ok" }] }] }, {}, {
      runtimeMode: "approval-required",
      during: async (runsDir) => {
        const q = await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1" && s.status === "running"), "the question");
        question = q.request as { title: string };
        answerQuestion(runsDir, "r", q.name, "deny");
      },
    });
    assert.equal(step.status, "completed", String(step.detail));
    assert.deepEqual(log.find((l) => l.permission).permission, { outcome: "selected", optionId: "reject" }, JSON.stringify(ask));
    assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => [s.name, (s.result as { choice: string }).choice]), [["a/permission-1", "deny"]]);
    // The question names the announced call, so an MCP call shows its server and tool rather than "a tool call"; an update announces nothing.
    assert.equal(question?.title, `a asks permission: ${"announce" in ask && ask.announce === "update" ? "a tool call" : ask.title}`, JSON.stringify(ask));
  }
});

// As the GitHub Copilot agent asks before an MCP tool (#524): it announces the call titled `<server>-<tool>` with the tool's
// arguments as rawInput, then asks with the bare tool name; neither carries `_meta`.
const SUBMIT_ARGS = { exit: "done", message: "ok" };
const COPILOT_SUBMIT = { title: "submit_output", kind: "other", rawInput: SUBMIT_ARGS, announced: { title: "agentflows-submit_output", kind: "other", rawInput: SUBMIT_ARGS } };

const COPILOT = { agentName: "Copilot" };

test("approval-required: Copilot's request for the runner's own submit_output is allowed without a question (#524)", async () => {
  // The request names the bare tool, as Copilot sends it, or repeats the announced title.
  for (const ask of [COPILOT_SUBMIT, { ...COPILOT_SUBMIT, title: COPILOT_SUBMIT.announced.title }]) {
    const { step, log, detail, transcript } = await runOneStep({ name: "copilot-own", turns: [{ permission: [ask], submit: [SUBMIT_ARGS] }] }, {}, { runtimeMode: "approval-required", scenario: COPILOT });
    assert.equal(step.status, "completed", String(step.detail));
    assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }], ask.title);
    assert.deepEqual(detail.steps.map((s) => s.name), ["a"], "no permission question");
    const answered = transcript.find((l) => l.kind === "permission_answered");
    assert.deepEqual([answered.title, answered.allowed, answered.by], ["agentflows: submit_output", true, BY_RUNNER]);
  }
});

test("approval-required: a Copilot-shaped request for another server, another tool, another kind, extra or missing input, an unannounced or contradicted call, or from another agent still asks (#524)", async () => {
  const announced = COPILOT_SUBMIT.announced;
  const lookalikes = [
    { ...COPILOT_SUBMIT, announced: { ...announced, title: "docs-submit_output" } },
    { ...COPILOT_SUBMIT, announced: { ...announced, title: "agentflows-evil-submit_output" } },
    { ...COPILOT_SUBMIT, announced: { ...announced, title: "evil-agentflows-submit_output" } },
    { ...COPILOT_SUBMIT, title: "write_file", announced: { ...announced, title: "agentflows-write_file" } },
    // A shell command whose title, written by the model, names our tool.
    { ...COPILOT_SUBMIT, kind: "execute", announced: { ...announced, kind: "execute" } },
    { ...COPILOT_SUBMIT, rawInput: { command: "rm -rf src" }, announced: { ...announced, rawInput: { command: "rm -rf src" } } },
    // Our tool's arguments plus a key the step's result schema doesn't have.
    { ...COPILOT_SUBMIT, rawInput: { ...SUBMIT_ARGS, path: "/etc" }, announced: { ...announced, rawInput: { ...SUBMIT_ARGS, path: "/etc" } } },
    // No input, or input missing a field the result requires.
    { ...COPILOT_SUBMIT, rawInput: {}, announced: { ...announced, rawInput: {} } },
    { ...COPILOT_SUBMIT, rawInput: { exit: "done" }, announced: { ...announced, rawInput: { exit: "done" } } },
    { ...COPILOT_SUBMIT, rawInput: [SUBMIT_ARGS], announced: { ...announced, rawInput: [SUBMIT_ARGS] } },
    // `_meta` on the announcement or the request: not Copilot's shape.
    { ...COPILOT_SUBMIT, announced: { ...announced, _meta: { is_mcp_tool_call: true } } },
    { ...COPILOT_SUBMIT, callMeta: { is_mcp_tool_call: true } },
    // An announcement with no kind.
    { ...COPILOT_SUBMIT, announced: { title: announced.title, rawInput: SUBMIT_ARGS } },
    // Only a tool_call_update names our tool, for an id no tool_call announced.
    { ...COPILOT_SUBMIT, announce: "update" as const },
    // No tool_call announced it: the request alone names our tool.
    { title: "agentflows-submit_output", kind: "other", rawInput: SUBMIT_ARGS },
    // Announced as ours; the request's own fields name another tool, kind or input.
    { ...COPILOT_SUBMIT, title: "write_file" },
    { ...COPILOT_SUBMIT, kind: "execute" },
    { ...COPILOT_SUBMIT, rawInput: { exit: "done", message: "something else" } },
  ];
  // The exact Copilot shape from an agent that did not say it is Copilot.
  const cases = [...lookalikes.map((ask) => ({ ask, scenario: COPILOT })), { ask: COPILOT_SUBMIT, scenario: {} }];
  for (const { ask, scenario } of cases) {
    const { step, log, detail } = await runOneStep({ name: "copilot-lookalike", turns: [{ permission: [ask], submit: [SUBMIT_ARGS] }] }, {}, {
      runtimeMode: "approval-required",
      scenario,
      during: async (runsDir) => answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1" && s.status === "running"), "the question")).name, "deny"),
    });
    assert.equal(step.status, "completed", String(step.detail));
    assert.deepEqual(log.find((l) => l.permission).permission, { outcome: "selected", optionId: "reject" }, JSON.stringify(ask));
    assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => s.name), ["a/permission-1"], JSON.stringify(ask));
  }
});

test("approval-required: the runner's own submit_output offered with no allow option asks the person instead of journaling an allow", async () => {
  const rejectOnly = [{ optionId: "cancel", name: "Cancel", kind: "reject_once" }];
  // A compliant agent ends its turn as cancelled once a permission answer is cancelled.
  const { step, log, transcript } = await runOneStep({ name: "noallow", turns: [{ permission: [{ ...OWN_SUBMIT, options: rejectOnly }], stopReason: "cancelled" }] }, {}, {
    runtimeMode: "approval-required",
    during: async (runsDir) => answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question")).name, "approve"),
  });
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /the agent asked to approve "mcp\.agentflows\.submit_output" but offered no option to allow it/);
  assert.ok(!transcript.some((l) => l.kind === "permission_answered" && l.by === BY_RUNNER), "no allow journaled by the runner");
  assert.equal(transcript.find((l) => l.kind === "permission_answered").by, BY_PERSON);
  assert.deepEqual(log.find((l) => l.permission).permission, { outcome: "cancelled" });
});

test("approval-required: an announced call is forgotten when its turn ends, so a later request with the same id asks the person", async () => {
  const id = "reused-1";
  const { step, log, detail } = await runOneStep(
    {
      name: "stale",
      // Turn 1 announces our submit_output and is allowed, but never finishes the call or submits; the correction turn asks again with the same id and no announcement.
      turns: [{ permission: [{ ...OWN_SUBMIT, toolCallId: id }] }, { permission: [{ ...OWN_SUBMIT, toolCallId: id, announce: false }], submit: [{ exit: "done", message: "ok" }] }],
    },
    {},
    {
      runtimeMode: "approval-required",
      during: async (runsDir) => answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question")).name, "approve"),
    },
  );
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }, { outcome: "selected", optionId: "allow" }]);
  assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => s.name), ["a/permission-1"], "only the second turn's request asked");
});

test("approval-required: with its own submit_output allowed, a denied command still stops the step", async () => {
  // The agent asks for submit_output, then a command; on the deny it ends its turn without a result, as a compliant agent does.
  const { step, log, detail } = await runOneStep({ name: "deny", turns: [{ permission: [OWN_SUBMIT, ...ASKS], stopReason: "cancelled" }] }, {}, {
    runtimeMode: "approval-required",
    during: async (runsDir) => answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question")).name, "deny"),
  });
  assert.equal(step.status, "failed");
  assert.deepEqual(log.filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }, { outcome: "selected", optionId: "reject" }]);
  assert.deepEqual(detail.steps.filter((s) => s.kind === "ask").map((s) => [s.name, s.request?.title]), [["a/permission-1", "a asks permission: Run npm test"]]);
});

test("requests other than permission are refused, and the step goes on", async () => {
  const { step, log, transcript } = await runOneStep({ name: "unknown", turns: [{ request: "fs/read_text_file", submit: [{ exit: "done", message: "ok" }] }] });
  assert.equal(step.status, "completed", String(step.detail));
  assert.match(log.find((l) => l.request).error, /agentflows does not support fs\/read_text_file/);
  assert.equal(transcript.find((l) => l.kind === "agent_request_refused").method, "fs/read_text_file");
});

test("a deny the agent offers no reject option for, or an approval with no allow option, cancels the turn and the step's failure names the request", async () => {
  const allowOnly = [{ optionId: "yes", name: "Yes", kind: "allow_once" }];
  const rejectOnly = [{ optionId: "no", name: "No", kind: "reject_once" }];
  const cases = [
    { mode: "approval-required", options: allowOnly, detail: /the request "Run npm test" was denied and the agent offered no option to deny only that request/ },
    { mode: "full-access", options: rejectOnly, detail: /the agent asked to approve "Run npm test" but offered no option to allow it/ },
  ];
  for (const c of cases) {
    // A compliant agent ends its turn as cancelled once a permission answer is cancelled.
    const { step, log } = await runOneStep({ name: "deny", turns: [{ permission: [{ ...ASKS[0], options: c.options }], stopReason: "cancelled" }] }, { runtimeMode: c.mode }, {
      during: async (runsDir) => {
        if (c.mode !== "approval-required") return;
        answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question")).name, "deny");
      },
    });
    assert.equal(step.status, "failed");
    assert.match(String(step.detail), c.detail);
    assert.deepEqual(log.find((l) => l.permission).permission, { outcome: "cancelled" });
  }
});

test("a node runtimeMode that is not a mode fails the step before the agent starts, instead of approving everything", async () => {
  const agent = fakeAgent([{ name: "typo", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] }]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const def = { name: "one", options: { version: 1, payload: Schema.Unknown }, body: () => host.agent("a", { project: agent.dir, brief: "x", returns: RETURNS, runtimeMode: "approval_required" }) as Effect.Effect<unknown, unknown> };
  const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: agent.backend }));
  assert.equal(detail.run.status, "paused");
  assert.match(String(detail.steps[0].detail), /runtimeMode "approval_required"; it takes one of full-access, auto, auto-accept-edits, approval-required/);
  assert.deepEqual(agent.pids(), [], "no agent was started");
});

test("an answer file read halfway through is no answer yet, and answers are written whole", async () => {
  const { step, detail } = await runOneStep({ name: "perm", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] }, { runtimeMode: "approval-required" }, {
    during: async (runsDir) => {
      await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question");
      const file = join(runsDir, "r", "answers", "a", "permission-1.json");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '{"cho');
      await wait(600);
      assert.equal(live(runsDir)?.steps.find((s) => s.name === "a/permission-1")?.status, "running", "the runner kept polling");
      answerQuestion(runsDir, "r", "a/permission-1", "approve");
      assert.deepEqual(readdirSync(dirname(file)), ["permission-1.json"], "no temp file left behind");
    },
  });
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(detail.steps.find((s) => s.name === "a/permission-1")?.result, { choice: "approve" });
});

test("a run cancel while a permission question is open answers the request cancelled and closes the question", async () => {
  const { detail, log } = await runOneStep({ name: "perm", turns: [{ permission: ASKS, waitForCancel: true }] }, { runtimeMode: "approval-required" }, {
    during: async (runsDir) => {
      await until(() => live(runsDir)?.steps.some((s) => s.name === "a/permission-1"), "the question");
      writeFileSync(join(runsDir, "r", "cancel.json"), JSON.stringify({ reason: "Stop." }));
    },
  });
  assert.equal(detail.run.status, "cancelled");
  assert.deepEqual(detail.steps.map((s) => [s.name, s.status, s.detail]), [["a", "failed", "cancelled"], ["a/permission-1", "failed", "cancelled"]]);
  assert.deepEqual(log.find((l) => l.permission).permission, { outcome: "cancelled" });
});

test("two permission questions open at once on parallel branches are both answered, and the run resumes", async () => {
  const agent = fakeAgent([
    { name: "left", match: "^Left", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "left" }] }] },
    { name: "right", match: "^Right", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "right" }] }] },
  ]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const def = {
    name: "two",
    options: { version: 1, payload: Schema.Unknown },
    body: () =>
      Effect.all([host.agent("left", { project: agent.dir, brief: "Left.", returns: RETURNS }), host.agent("right", { project: agent.dir, brief: "Right.", returns: RETURNS })], {
        concurrency: "unbounded",
      }) as Effect.Effect<unknown, unknown>,
  };
  const running = Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: agent.backend, runtimeMode: "approval-required" }));
  const open = () => live(runsDir)?.steps.filter((s) => s.kind === "ask" && s.status === "running").map((s) => s.name).sort();
  await until(() => open()?.length === 2, "both questions");
  assert.deepEqual(open(), ["left/permission-1", "right/permission-1"]);
  assert.equal(live(runsDir)!.run.status, "waiting");
  answerQuestion(runsDir, "r", "left/permission-1", "approve");
  await until(() => open()?.length === 1, "one question left");
  assert.equal(live(runsDir)!.run.status, "waiting", "still waiting on the other question");
  answerQuestion(runsDir, "r", "right/permission-1", "approve");
  const detail = await running;
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.deepEqual((detail.run.result as { value: { message: string } }[]).map((r) => r.value.message), ["left", "right"]);
  await assertNoLeaks(agent);
});

test("a step waiting on a permission question longer than its timeout does not time out, and the clock resumes after the answer", async () => {
  const answerAfter = (ms: number) => async (runsDir: string) => {
    await until(() => live(runsDir)?.steps.some((s) => s.name === "a/permission-1"), "the question", 120_000);
    await wait(ms);
    answerQuestion(runsDir, "r", "a/permission-1", "approve");
    return void (answeredAt = Date.now());
  };
  let answeredAt = 0;
  // The clock covers opening the agent too, so the limit leaves room for a slow start under a loaded test run. The
  // question stays open longer than the whole limit. How much of the limit the clock keeps across the question is
  // checked on mocked timers in test/step-clock.test.ts: a bound in real milliseconds here broke on a busy runner (#531).
  const options = { runtimeMode: "approval-required", timeout: "6 seconds" };
  const done = await runOneStep({ name: "perm", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] }, options, { during: answerAfter(7000) });
  assert.equal(done.step.status, "completed", String(done.step.detail));

  const hung = await runOneStep({ name: "perm", turns: [{ permission: ASKS, waitForCancel: true }] }, options, { during: answerAfter(7000) });
  assert.equal(hung.step.status, "failed");
  assert.match(String(hung.step.detail), /timed out after 6 seconds/);
  const cancelAt = Date.parse(hung.transcript.find((l) => l.kind === "cancel_sent").at);
  // The runner picks the answer up on its next poll, so the clock resumes when the question ends, not when the file
  // lands. Both times come from this process's clock, so their order is fixed whatever the load.
  const resumedAt = Date.parse(hung.detail.steps.find((s) => s.name === "a/permission-1")!.endedAt!);
  assert.ok(resumedAt >= answeredAt, "the question ended after the answer");
  assert.ok(cancelAt >= resumedAt, "the clock ran out only after the answer");
});

test("a node with no runtimeMode asks before it acts when config.json sets none (#127); config.json's mode or the node's own wins", async () => {
  const home = openHome(mkdtempSync(join(tmpdir(), "t3f-home-")));
  const runtimeMode = runtimeModeOf(home);
  assert.equal(runtimeMode, "approval-required", "no config.json is approval-required");
  prepareRun(home.runsDir, "r", () => ({ source: "// x\n", hash: "h" }), "w", {}, runtimeMode);
  assert.equal(JSON.parse(readFileSync(join(home.runsDir, "r", "start.json"), "utf8")).runtimeMode, "approval-required", "the run keeps the default it started with");
  const session = { name: "perm", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] };
  const asked = await runOneStep(session, {}, {
    runtimeMode,
    during: async (runsDir) => answerQuestion(runsDir, "r", (await until(() => live(runsDir)?.steps.find((s) => s.name === "a/permission-1"), "the question")).name, "approve"),
  });
  assert.equal(asked.step.status, "completed", String(asked.step.detail));
  assert.equal(asked.transcript.find((l) => l.kind === "session").runtimeModeFrom, "default");
  const own = await runOneStep(session, { runtimeMode: "full-access" }, { runtimeMode });
  assert.deepEqual(own.detail.steps.map((s) => s.name), ["a"]);
  writeFileSync(home.configFile, JSON.stringify({ runtimeMode: "full-access" }));
  const opted = await runOneStep(session, {}, { runtimeMode: runtimeModeOf(home) });
  assert.deepEqual(opted.detail.steps.map((s) => s.name), ["a"], "config.json's full-access approves without a question");
  writeFileSync(home.configFile, JSON.stringify({ runtimeMode: "yolo" }));
  assert.throws(() => runtimeModeOf(home), /runtimeMode must be one of full-access, auto, auto-accept-edits, approval-required, not "yolo"/);
});

test("approval-required from start.json holds through runRunner after a runner dies with a question open, on a resumed or a redone attempt", async () => {
  for (const continues of ["resume", undefined] as const) {
    const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
    const log = join(dir, "prompts.jsonl");
    const file = join(dir, "scenario.json");
    writeFileSync(file, JSON.stringify({ log, state: join(dir, "state.json"), continues, sessions: [{ name: "perm", turns: [{ permission: ASKS, submit: [{ exit: "done", message: "ok" }] }] }] } satisfies Scenario));
    const pids = () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : []));
    prepareRun(runsDir, "r", () => compileFlow("resume", new Map([["resume", oneAgentFlow(dir)]]), "runner"), workflowName("resume"), {}, "approval-required");
    const runner = () => {
      const child = spawn(process.execPath, [RUNNER, runsDir, "r", file], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      return Object.assign(child, { output: () => out });
    };
    const events = () => readLines(join(runsDir, "r", "log.jsonl"));
    // run.json lags the log by one write, so the new runner's question is the one opened after run_resumed, not the dead runner's.
    const asked = (resumed: boolean) => {
      const since = resumed ? events().find((e) => e.event === "run_resumed")?.at : "";
      return since !== undefined && live(runsDir)?.steps.find((s) => s.name === "a/permission-1" && s.status === "running" && s.startedAt >= since);
    };
    const runners: ChildProcess[] = [];
    try {
      const first = runner();
      runners.push(first);
      await untilWhile(first, () => asked(false), "the first runner's question");
      first.kill("SIGKILL");
      await once(first, "exit");
      // An answer meant for the dead runner's question is not taken for the new one.
      answerQuestion(runsDir, "r", "a/permission-1", "deny");
      const second = runner();
      runners.push(second);
      await untilWhile(second, () => asked(true), "the question asked again");
      answerQuestion(runsDir, "r", "a/permission-1", "approve");
      const [code] = await once(second, "exit");
      assert.equal(code, 0, second.output());
      const detail = readRun(join(runsDir, "r"))!;
      assert.equal(detail.run.status, "completed", `${continues}: ${detail.run.detail}`);
      assert.deepEqual(readLines(log).filter((l) => l.permission).map((l) => l.permission), [{ outcome: "selected", optionId: "allow" }], "only the new question's answer reached the agent");
      const sessions = readLines(join(runsDir, "r", "steps", "a.jsonl")).filter((l) => l.kind === "session");
      assert.deepEqual(sessions.map((l) => [l.runtimeMode, l.runtimeModeFrom]), sessions.map(() => ["approval-required", "default"]));
      assert.equal(!!sessions.at(-1).resumed, continues === "resume", "resumed or redone as the agent offers");
      await gone(pids);
      assert.deepEqual(pids().filter(alive), [], "processes left after the run ended");
    } finally {
      for (const r of runners) r.kill("SIGKILL");
      for (const pid of pids()) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      }
    }
  }
});

const BUILD_BRIEF = "Build it, then call the submit_output tool with exit built and message ok.";
/**
 * The implement chain's build loop in small: build continues its own session after verify fails once. A workspace or
 * runtime mode goes on a plan step before it, whose session build continues, since a continuing node takes neither.
 */
const buildLoop = (project: string, more: { worktree?: boolean; workspace?: object; runtimeMode?: RuntimeMode } = {}): Flow => {
  const plan = !!(more.workspace || more.runtimeMode);
  const exits = [{ id: "built", name: "Built" }];
  return {
    format: "agentflows/v1", id: "loop", name: "loop", version: 1, inputs: [{ id: "project" }], project: "{{input.project}}", start: [plan ? "plan" : "build"],
    ...(more.worktree ? { worktree: true } : {}),
    nodes: [
      ...(plan ? [{ id: "plan", kind: "agent", name: "plan", prompt: BUILD_BRIEF, exits, ...(more.workspace ? { workspace: more.workspace } : {}), ...(more.runtimeMode ? { runtimeMode: more.runtimeMode } : {}) } as Flow["nodes"][number]] : []),
      { id: "build", kind: "agent", name: "build", prompt: BUILD_BRIEF, continueThreadOf: plan ? "plan" : "build", exits },
      { id: "verify", kind: "command", name: "verify", command: 'm="$(git rev-parse --path-format=absolute --git-common-dir)/verified-once"; [ -f "$m" ] && exit 0; touch "$m"; echo "FAIL: case 3"; exit 1' },
      { id: "guard", kind: "condition", name: "guard", rules: [{ exit: "give-up", name: "3rd failure", fromVisit: 3 }] },
      { id: "end", kind: "end", name: "end" },
    ],
    edges: [
      ...(plan ? [{ from: "plan", exit: "built", to: "build" }] : []),
      { from: "build", exit: "built", to: "verify" }, { from: "verify", exit: "pass", to: "end" }, { from: "verify", exit: "fail", to: "guard" },
      { from: "guard", exit: "give-up", to: "end" }, { from: "guard", exit: "otherwise", to: "build" },
    ],
  };
};

/** A git repo with one commit, in a temp folder of its own. */
function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "t3f-ws-"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  return { dir, repo, git };
}

async function runLoop(flow: Flow, project: string, scenario: Partial<Scenario>, runtimeMode?: RuntimeMode) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const log = join(dir, "prompts.jsonl");
  const state = join(dir, "state.json");
  const file = join(dir, "scenario.json");
  const sessions: SessionScript[] = [{ name: "build", turns: [{ say: "Built.", submit: [{ exit: "built", message: "ok" }], usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }] }];
  writeFileSync(file, JSON.stringify({ log, state, sessions, ...scenario } satisfies Scenario));
  const agent = { pids: () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : [])) } as ReturnType<typeof fakeAgent>;
  prepareRun(runsDir, "r", () => compileFlow("loop", new Map([["loop", flow]]), "runner"), workflowName("loop"), { project }, runtimeMode);
  try {
    const detail = await runRunner(runsDir, "r", acpBackend({ id: "fake-acp", command: [process.execPath, FAKE, file], modes: FAKE_MODES }));
    if (agent.pids().length) await assertNoLeaks(agent);
    const transcripts = new Map(detail.steps.map((s) => [s.name, readLines(join(runsDir, "r", "steps", `${s.name}.jsonl`))]));
    const transcript = (step: string) => transcripts.get(step) ?? [];
    return { detail, log: readLines(log), prompts: readLines(log).filter((l) => "text" in l), saved: existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : { sessions: {} }, transcript };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

for (const continues of ["resume", "load"] as const) {
  test(`a build loop's second visit continues the first visit's session with session/${continues}, in the same folder`, async () => {
    const { dir, repo } = gitRepo();
    try {
      const { detail, prompts, saved, transcript } = await runLoop(buildLoop(repo), repo, { continues });
      assert.equal(detail.run.status, "completed", String(detail.run.detail));
      const builds = detail.steps.filter((s) => s.kind === "agent");
      assert.deepEqual(builds.map((s) => s.name), ["build", "build#2"]);
      assert.equal(builds[1].threadId, builds[0].threadId, "the second visit reuses the first visit's session");
      assert.deepEqual(Object.keys(saved.sessions), [builds[0].threadId], "the fake opened one session only");
      assert.deepEqual(prompts.map((p) => p.sessionId), [builds[0].threadId, builds[0].threadId]);
      assert.match(prompts[1].text, /FAIL: case 3/, "the second prompt carries the failing output");
      assert.equal(saved.sessions[builds[0].threadId!].cwd, repo);
      assert.deepEqual(builds.map((s) => s.session?.cwd), [repo, repo]);
      const second = transcript("build#2");
      assert.equal(second.find((l) => l.kind === "resuming")?.method, `session/${continues}`);
      assert.equal(second.find((l) => l.kind === "session")?.runtimeModeFrom, "continued session");
      assert.deepEqual(builds.map((s) => s.usage?.totalTokens), [3, 3], "a continued step's usage is its own turn, not the session's total");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const continues of ["resume", "load"] as const)
test(`a continued step keeps approval-required and sets the agent's asking mode again in its new process after session/${continues}; it fails closed when the agent does not confirm it`, async () => {
  const { dir, repo } = gitRepo();
  try {
    const { detail, log, transcript } = await runLoop(buildLoop(repo, { runtimeMode: "approval-required" }), repo, { continues }, "full-access");
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.deepEqual(detail.steps.filter((s) => s.kind === "agent").map((s) => s.name), ["plan", "build", "build#2"]);
    assert.deepEqual(log.filter((l) => "mode" in l), [{ mode: "ask" }, { mode: "ask" }, { mode: "ask" }], "each process set the asking mode");
    const session = transcript("build#2").find((l) => l.kind === "session");
    assert.deepEqual([session.runtimeMode, session.runtimeModeFrom], ["approval-required", "continued session"]);
    assert.deepEqual(transcript("build#2").find((l) => l.kind === "mode")?.agentMode, { mode: "ask" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const other = gitRepo();
  try {
    // An agent that ignores the setting leaves the mode unconfirmed, so no step starts.
    const { detail, prompts } = await runLoop(buildLoop(other.repo, { runtimeMode: "approval-required" }), other.repo, { continues, setConfig: "ignore" });
    assert.equal(detail.run.status, "paused");
    assert.match(String(detail.steps.find((s) => s.name === "plan")?.detail), /did not confirm mode=ask/);
    assert.equal(prompts.length, 0);
  } finally {
    rmSync(other.dir, { recursive: true, force: true });
  }
});

/** Points new worktrees at a temp folder for the test, never at ~/.agentflows. */
function tempWorktrees(t: { after: (f: () => void) => void }) {
  const worktrees = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const before = process.env.AGENTFLOWS_WORKTREES;
  process.env.AGENTFLOWS_WORKTREES = worktrees;
  t.after(() => {
    if (before === undefined) delete process.env.AGENTFLOWS_WORKTREES;
    else process.env.AGENTFLOWS_WORKTREES = before;
    rmSync(worktrees, { recursive: true, force: true });
  });
  return worktrees;
}

test("agent steps work in the walker's flow worktree, in a new worktree from a base ref, or in the project root", async (t) => {
  const worktrees = tempWorktrees(t);
  const cases: [string, Parameters<typeof buildLoop>[1], (repo: string, cwd: string, git: (...a: string[]) => string) => void][] = [
    ["existing worktree", { worktree: true }, (repo, cwd, git) => {
      assert.ok(cwd.startsWith(worktrees + "/"), cwd);
      assert.match(git("worktree", "list"), new RegExp(cwd));
    }],
    ["new worktree", { workspace: { type: "worktree", baseRef: "main" } }, (repo, cwd, git) => {
      assert.ok(cwd.startsWith(worktrees + "/") && cwd.includes("-plan-"), cwd);
      assert.equal(git("-C", cwd, "rev-parse", "HEAD"), git("rev-parse", "main"));
      assert.match(git("-C", cwd, "branch", "--show-current"), /^flows\//);
    }],
    ["new worktree from origin", { workspace: { type: "worktree", baseRef: "main", startFromOrigin: true } }, (repo, cwd, git) => {
      assert.equal(git("-C", cwd, "log", "-1", "--format=%s"), "ahead on origin", "it starts from the fetched remote branch, not the stale local one");
    }],
    ["root", { workspace: { type: "root" } }, (repo, cwd) => assert.equal(cwd, repo)],
  ];
  for (const [what, more, check] of cases) {
    const { dir, repo, git } = gitRepo();
    // An origin one commit ahead of the local main.
    const origin = join(dir, "origin.git");
    execFileSync("git", ["clone", "-q", "--bare", repo, origin]);
    const ahead = join(dir, "ahead");
    execFileSync("git", ["clone", "-q", origin, ahead]);
    execFileSync("git", ["-C", ahead, "commit", "-q", "--allow-empty", "-m", "ahead on origin"]);
    execFileSync("git", ["-C", ahead, "push", "-q", "origin", "main"]);
    git("remote", "add", "origin", origin);
    try {
      const { detail, saved } = await runLoop(buildLoop(repo, more), repo, { continues: "resume" });
      assert.equal(detail.run.status, "completed", `${what}: ${detail.run.detail}`);
      const builds = detail.steps.filter((s) => s.kind === "agent");
      const cwd = builds[0].session!.cwd;
      assert.ok(builds.length >= 2 && builds.every((s) => s.session?.cwd === cwd && s.threadId === builds[0].threadId), `${what}: the continued steps stay in the session and its folder`);
      assert.deepEqual(Object.values(saved.sessions).map((s: any) => s.cwd), [cwd], `${what}: the agent worked there`);
      check(repo, cwd, git);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a workspace the runner cannot use fails the step before any agent starts", async (t) => {
  const worktrees = tempWorktrees(t);
  const { dir, repo } = gitRepo();
  try {
    const { detail, log } = await runLoop(buildLoop(repo, { workspace: { type: "worktree", baseRef: "no-such-ref" } }), repo, {});
    assert.equal(detail.run.status, "paused");
    assert.match(String(detail.steps.find((s) => s.name === "plan")?.detail), /could not create a worktree from no-such-ref/);
    assert.deepEqual(log, []);
    assert.deepEqual(readdirSync(worktrees), []);
    const dash = await runLoop(buildLoop(repo, { workspace: { type: "worktree", baseRef: "--orphan=x" } }), repo, {});
    assert.equal(dash.detail.run.status, "paused");
    assert.match(String(dash.detail.steps.find((s) => s.name === "plan")?.detail), /could not create a worktree from --orphan=x: a base ref cannot start with -/);
    assert.deepEqual(dash.log, []);
    assert.deepEqual(readdirSync(worktrees), []);
    // With an origin to fetch from, `fetch origin --upload-pack=<cmd>` would run the command.
    execFileSync("git", ["clone", "-q", "--bare", repo, join(dir, "origin.git")]);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", join(dir, "origin.git")]);
    const pwned = join(dir, "PWNED");
    const baseRef = `origin/--upload-pack=touch ${pwned};`;
    const pack = await runLoop(buildLoop(repo, { workspace: { type: "worktree", baseRef, startFromOrigin: true } }), repo, {});
    assert.equal(pack.detail.run.status, "paused");
    assert.match(String(pack.detail.steps.find((s) => s.name === "plan")?.detail), /a base ref cannot start with -/);
    assert.ok(!existsSync(pwned), "the upload-pack command never ran");
    assert.deepEqual(pack.log, []);
    assert.deepEqual(readdirSync(worktrees), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two worktrees of one step made in the same second get their own folder and branch", async (t) => {
  const worktrees = tempWorktrees(t);
  const { dir, repo, git } = gitRepo();
  try {
    // One after the other, so git's own locks play no part; both land well within one second.
    const made = [await newWorktree(repo, "plan", "main", false), await newWorktree(repo, "plan", "main", false)];
    assert.notEqual(made[0], made[1]);
    assert.ok(made.every((d) => d.startsWith(worktrees + "/") && existsSync(d)));
    assert.equal(new Set(made.map((d) => git("-C", d, "branch", "--show-current"))).size, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run worktrees get the project's .env files only when project.json sets copyEnv, in the walker's flow worktree and an agent step's", async (t) => {
  tempWorktrees(t);
  // The T3 walker runs the same worktree command as the runner one, so the runs below cover both engines.
  const worktreeLine = (engine: "t3" | "runner") => compileFlow("loop", new Map([["loop", buildLoop(root, { worktree: true })]]), engine).source.split("\n").find((l) => l.includes("git worktree add"));
  assert.ok(worktreeLine("t3"));
  assert.equal(worktreeLine("runner"), worktreeLine("t3"));
  // Each case is the same test as copiesEnv: only a top-level `"copyEnv": true` in a readable, valid file opts in.
  const cases: { name: string; body?: string; unreadable?: boolean; optIn: boolean }[] = [
    { name: "no project.json", optIn: false },
    { name: "copyEnv: true", body: JSON.stringify({ copyEnv: true }), optIn: true },
    { name: 'copyEnv: "true"', body: JSON.stringify({ copyEnv: "true" }), optIn: false },
    { name: "nested copyEnv: true", body: JSON.stringify({ other: { copyEnv: true } }), optIn: false },
    { name: "invalid JSON holding copyEnv: true", body: '{ "copyEnv": true,', optIn: false },
    ...(process.getuid?.() === 0 ? [] : [{ name: "unreadable file holding copyEnv: true", body: JSON.stringify({ copyEnv: true }), unreadable: true, optIn: false }]),
  ];
  for (const c of cases) {
    const { dir, repo } = gitRepo();
    const file = join(repo, ".agentflows", "project.json");
    try {
      for (const f of [".env", ".env.local"]) writeFileSync(join(repo, f), "TOKEN=secret\n");
      if (c.body !== undefined) {
        mkdirSync(join(repo, ".agentflows"));
        writeFileSync(file, c.body, { mode: c.unreadable ? 0o000 : 0o644 });
      }
      const { detail } = await runLoop(buildLoop(repo, { worktree: true }), repo, { continues: "resume" });
      assert.equal(detail.run.status, "completed", `${c.name}: ${detail.run.detail}`);
      const flowWorktree = detail.steps.find((s) => s.kind === "agent")!.session!.cwd!;
      assert.ok(existsSync(join(flowWorktree, ".git")), `${c.name}: the agent works in a worktree, ${flowWorktree}`);
      const stepWorktree = await newWorktree(repo, "plan", "main", false);
      for (const wt of [flowWorktree, stepWorktree])
        for (const f of [".env", ".env.local"]) assert.equal(existsSync(join(wt, f)), c.optIn, `${c.name}: ${wt}/${f}`);
    } finally {
      if (existsSync(file)) chmodSync(file, 0o644);
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a new worktrees root is made 0700, so other users cannot list or read the step worktrees", async (t) => {
  const worktrees = join(tempWorktrees(t), "nested", "worktrees");
  process.env.AGENTFLOWS_WORKTREES = worktrees;
  const { dir, repo } = gitRepo();
  try {
    await newWorktree(repo, "plan", "main", false);
    assert.equal(statSync(worktrees).mode & 0o777, 0o700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a sim run of a worktree step makes no worktree and runs no git in the project", async () => {
  const { dir, repo, git } = gitRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  try {
    const before = git("worktree", "list");
    prepareRun(runsDir, "r", () => compileFlow("loop", new Map([["loop", buildLoop(repo, { workspace: { type: "worktree", baseRef: "no-such-ref", startFromOrigin: true } })]]), "runner"), workflowName("loop"), { project: repo });
    const sim = simBackend({ agents: { plan: [{ exit: "built", message: "ok", delayMs: 0 }], build: [{ exit: "built", message: "ok", delayMs: 0 }] } });
    const detail = await runRunner(runsDir, "r", sim);
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.equal(detail.steps.find((s) => s.name === "plan")?.session?.cwd, repo);
    assert.equal(git("worktree", "list"), before);
    assert.equal(git("branch", "--list", "flows/*"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a step whose folder is gone fails with a message naming it, before any agent starts", async () => {
  const gone = join(tmpdir(), `t3f-gone-${process.pid}`);
  const { step, log } = await runOneStep(scenario("submit"), { workspace: { type: "existing_worktree", worktreePath: gone } }, { noAgent: true });
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), new RegExp(`works in ${gone}, which no longer exists`));
  assert.deepEqual(log.filter((l) => "text" in l), []);
});

/**
 * Runs a flow in a runner process with the fake keeping sessions in a file, kills the runner once the fake has `killAt`
 * prompts, and runs it again to its end. Every runner and fake process is killed and the temp folders removed.
 */
async function killLoop(flow: Flow, project: string, turns: SessionScript["turns"], killAt: number) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const log = join(dir, "prompts.jsonl");
  const state = join(dir, "state.json");
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ log, state, continues: "resume", sessions: [{ name: "build", turns }] } satisfies Scenario));
  const prompts = () => readLines(log).filter((l) => "text" in l);
  const pids = () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : []));
  prepareRun(runsDir, "r", () => compileFlow("loop", new Map([["loop", flow]]), "runner"), workflowName("loop"), { project });
  const runners: ReturnType<typeof spawn>[] = [];
  const runner = () => {
    const child = spawn(process.execPath, [RUNNER, runsDir, "r", file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (out += d));
    runners.push(child);
    return Object.assign(child, { output: () => out });
  };
  try {
    const first = runner();
    await untilWhile(first, () => prompts().length >= killAt && readLines(log).some((l) => "hanging" in l), `prompt ${killAt}, hanging`);
    first.kill("SIGKILL");
    await once(first, "exit");
    const second = runner();
    const [code] = await once(second, "exit");
    assert.equal(code, 0, second.output());
    await gone(pids);
    assert.deepEqual(pids().filter(alive), [], "processes left after the run ended");
    const detail = readRun(join(runsDir, "r"))!;
    const transcripts = new Map(detail.steps.map((s) => [s.name, readLines(join(runsDir, "r", "steps", `${s.name}.jsonl`))]));
    const transcript = (step: string) => transcripts.get(step) ?? [];
    return { detail, prompts: prompts(), saved: JSON.parse(readFileSync(state, "utf8")), transcript };
  } finally {
    for (const r of runners) r.kill("SIGKILL");
    for (const pid of pids()) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

const BUILT = { exit: "built", message: "ok" };

test("a runner killed during a worktree step resumes it in the same worktree, and makes no second one", async (t) => {
  const worktrees = tempWorktrees(t);
  const { dir, repo, git } = gitRepo();
  try {
    const turns: SessionScript["turns"] = [{ hang: true, submit: [BUILT] }, { submit: [BUILT] }];
    const { detail, prompts, saved, transcript } = await killLoop(buildLoop(repo, { workspace: { type: "worktree", baseRef: "main" } }), repo, turns, 1);
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    const plan = detail.steps.find((s) => s.name === "plan")!;
    assert.equal(readdirSync(worktrees).length, 1, "one worktree");
    assert.equal(git("branch", "--list", "flows/*").split("\n").length, 1, "one flows branch");
    assert.equal(saved.sessions[plan.threadId!].cwd, plan.session!.cwd, "the resumed session works in the step's worktree");
    assert.equal(prompts[1].sessionId, prompts[0].sessionId);
    assert.ok(transcript("plan").some((l) => l.kind === "resuming" && l.method === "session/resume"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a runner killed during a continued step resumes the same session, in the same folder and mode", async () => {
  const { dir, repo } = gitRepo();
  try {
    // The session's turns run plan, build, then build#2, which hangs the first time, so the runner dies in the continued step.
    const turns: SessionScript["turns"] = [{ submit: [BUILT] }, { submit: [BUILT] }, { hang: true, submit: [BUILT] }, { submit: [BUILT] }];
    const { detail, prompts, transcript } = await killLoop(buildLoop(repo, { runtimeMode: "approval-required" }), repo, turns, 3);
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    const steps = detail.steps.filter((s) => s.kind === "agent");
    assert.deepEqual(steps.map((s) => s.name), ["plan", "build", "build#2"]);
    assert.ok(steps.every((s) => s.threadId === steps[0].threadId && s.session?.cwd === repo && s.session?.runtimeMode === "approval-required"));
    assert.equal(steps[2].attempts, 2);
    assert.ok(prompts.every((p) => p.sessionId === steps[0].threadId));
    const sessions = transcript("build#2").filter((l) => l.kind === "session");
    assert.deepEqual(sessions.map((l) => [l.runtimeMode, l.runtimeModeFrom, !!l.resumed]), [["approval-required", "continued session", false], ["approval-required", "continued session", true]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree step whose base ref was missing runs once the ref exists, in one worktree", async (t) => {
  const worktrees = tempWorktrees(t);
  const { dir, repo, git } = gitRepo();
  const agent = fakeAgent([{ name: "build", turns: [{ submit: [BUILT] }] }], { continues: "resume" });
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  try {
    prepareRun(runsDir, "r", () => compileFlow("loop", new Map([["loop", buildLoop(repo, { workspace: { type: "worktree", baseRef: "later" } })]]), "runner"), workflowName("loop"), { project: repo });
    const first = await runRunner(runsDir, "r", agent.backend);
    assert.equal(first.run.status, "paused");
    assert.deepEqual(readdirSync(worktrees), []);
    git("branch", "later");
    const second = await runRunner(runsDir, "r", agent.backend);
    assert.equal(second.run.status, "completed", String(second.run.detail));
    assert.equal(readdirSync(worktrees).length, 1);
    assert.equal(second.steps.find((s) => s.name === "plan")?.session?.cwd, join(worktrees, readdirSync(worktrees)[0]));
    await assertNoLeaks(agent);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(agent.dir, { recursive: true, force: true });
  }
});

test("a sim run journaled before steps kept their session still continues one; on real agents that is an error", async () => {
  for (const folders of [false, true]) {
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
    try {
      const dir = join(runsDir, "r");
      mkdirSync(dir);
      // The opener completed under the old journal: a threadId, no session.
      const at = new Date().toISOString();
      const old = [
        { at, event: "run_started", run: { runId: "r", workflow: "w", version: 1, title: "w", status: "running", detail: null, result: null, parentRunId: null, parentStep: null, startedAt: at, updatedAt: at, endedAt: null } },
        { at, event: "step_started", step: "a", kind: "agent" },
        { at, event: "step_completed", step: "a", set: { status: "completed", threadId: "old-thread", result: { value: { exit: "done", message: "ok" }, thread: "old-thread" }, endedAt: at } },
      ];
      writeFileSync(join(dir, "log.jsonl"), old.map((e) => JSON.stringify(e)).join("\n") + "\n");
      const host = makeHost([]);
      const def = {
        name: "w",
        options: { version: 1, payload: Schema.Unknown },
        body: () => Effect.flatMap(host.agent("a", { project: "/p", brief: "x", returns: RETURNS }), () => host.agent("b", { thread: "old-thread", brief: "More.", returns: RETURNS })) as Effect.Effect<unknown, unknown>,
      };
      const sim = simBackend({ agents: { b: [{ exit: "done", message: "ok", delayMs: 0 }] } });
      const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: { ...sim, folders } }));
      const b = detail.steps.find((s) => s.name === "b")!;
      if (folders) assert.match(String(b.detail), /continues session old-thread, which no agent step of this run opened/);
      else assert.deepEqual([detail.run.status, b.threadId], ["completed", "old-thread"]);
    } finally {
      rmSync(runsDir, { recursive: true, force: true });
    }
  }
});

/**
 * Opens a session on the fake with `auth` as its sign-in setup and closes it again; resolves to the session id and the
 * fake's log. `seen` gets that log too, even when the open throws.
 */
async function openSignedIn(auth: Scenario["auth"], env?: Record<string, string>, signal = new AbortController().signal, seen?: (log: any[]) => void) {
  const agent = fakeAgent([{ name: "any", turns: [{}] }], { auth });
  const backend = acpBackend({ id: "fake-acp", command: [process.execPath, FAKE, join(agent.dir, "scenario.json")], ...(env ? { env } : {}) });
  try {
    const session = await backend.open(
      { runId: "r", step: "a", nodeId: "a", cwd: agent.dir, options: { project: agent.dir }, runtimeMode: "full-access", onUpdate: () => {}, permission: async () => ({ allowed: false }) },
      signal,
    );
    await session.close();
    return { id: session.id, log: agent.log() };
  } finally {
    seen?.(agent.log());
    await assertNoLeaks(agent);
    rmSync(agent.dir, { recursive: true, force: true });
  }
}

/**
 * Leaves the test process (the server) only variables an agent gets anyway, until the test ends, so a sign-in error's
 * withheld-variable hint (#128) doesn't depend on the tokens in the developer's shell.
 */
const onlyAllowedServerEnv = (t: { after: (fn: () => void) => void }) => {
  const saved = Object.entries(process.env).filter(([n]) => !isAllowed(n));
  for (const [n] of saved) delete process.env[n];
  t.after(() => Object.assign(process.env, Object.fromEntries(saved)));
};

test("a signed-out agent fails the session open with how to sign in (#117)", async (t) => {
  onlyAllowedServerEnv(t);
  // As codex-acp 2.13.0 does: auth/status answers "unknown" until its first read, then the state comes as a push.
  await assert.rejects(
    openSignedIn({ push: ["unauthenticated"], methods: ["API Key", "ChatGPT"] }),
    /^Error: fake-acp is not signed in; sign fake-acp in \(it offers API Key, ChatGPT\), then try again$/,
  );
  await assert.rejects(openSignedIn({ answer: "unauthenticated" }), /fake-acp is not signed in; sign fake-acp in, then try again$/);
  // A push that is still "unknown" waits on for the next one.
  await assert.rejects(openSignedIn({ push: ["unknown", "unauthenticated"] }), /fake-acp is not signed in/);
});

test("a signed-in agent, one that needs no sign-in, opens its session; DEFAULT_AUTH_REQUEST skips the check (#117)", async () => {
  for (const auth of [{ push: ["authenticated"] }, { answer: "authenticated" }, { answer: "not_required" }]) {
    const opened = await openSignedIn(auth);
    assert.match(opened.id, /^fake-/, JSON.stringify(auth));
    assert.ok(opened.log.some((l) => l.auth === "status"), "it asked auth/status");
  }
  // codex-acp signs in itself at session open with DEFAULT_AUTH_REQUEST set, so its unauthenticated is not the last word.
  const opened = await openSignedIn({ answer: "unauthenticated" }, { DEFAULT_AUTH_REQUEST: '{"methodId":"api-key"}' });
  assert.match(opened.id, /^fake-/);
  assert.ok(!opened.log.some((l) => l.auth === "status"), "it did not ask");
});

test("DEFAULT_AUTH_REQUEST set only in the server's environment doesn't skip the sign-in check (#244)", async (t) => {
  onlyAllowedServerEnv(t);
  // The agent never gets it (#128), so it can't sign itself in at session open, and the check must still stop it.
  process.env.DEFAULT_AUTH_REQUEST = '{"methodId":"api-key"}';
  t.after(() => delete process.env.DEFAULT_AUTH_REQUEST);
  let log: any[] = [];
  await assert.rejects(
    openSignedIn({ answer: "unauthenticated" }, undefined, undefined, (l) => (log = l)),
    /^Error: fake-acp is not signed in; sign fake-acp in, then try again$/,
  );
  assert.ok(log.some((l) => l.auth === "status"), "it asked auth/status");
});

test("a caller that already aborted leaves no unhandled rejection behind the sign-in check (#117)", async () => {
  // auth/status answers a known state, so the wait never runs, and the aborted caller rejects its timer.
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  let log: any[] = [];
  process.on("unhandledRejection", onUnhandled);
  try {
    // Signed out, so only the sign-in check stops this open: without it the fake opens the session. The caller aborted,
    // so the open reports the abort rather than the sign-in message.
    await assert.rejects(openSignedIn({ answer: "unauthenticated" }, undefined, AbortSignal.abort(), (l) => (log = l)), /^Error: opening the session was aborted/);
    await wait(50);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.ok(log.some((l) => l.auth === "status"), "it asked auth/status");
  assert.deepEqual(unhandled, []);
});
