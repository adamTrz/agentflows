import "./git-isolation.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import { compileFlow, loadLibrary, workflowName } from "../src/compiler/compile.ts";
import type { Flow } from "../src/model/flow.ts";
import { alive, makeHost, readRun, runDefinition } from "../src/runner/host.ts";
import { acpBackend } from "../src/runner/acp.ts";
import { peer } from "../src/runner/jsonrpc.ts";
import { prepareRun, runRunner } from "../src/runner/runner.ts";
import type { Scenario, SessionScript } from "./fixtures/fake-acp/agent.ts";

const root = new URL("..", import.meta.url).pathname;
const FAKE = join(root, "test/fixtures/fake-acp/agent.ts");
const SUBMIT_MCP = join(root, "src/runner/submit-mcp.ts");
const shared: Scenario = JSON.parse(readFileSync(join(root, "test/fixtures/fake-acp/scenarios.json"), "utf8"));
const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A fake ACP backend following `sessions`, logging prompts and the pids it starts in a temp folder. */
function fakeAgent(sessions: SessionScript[]) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const log = join(dir, "prompts.jsonl");
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ log, sessions } satisfies Scenario));
  return {
    backend: acpBackend({ id: "fake-acp", command: [process.execPath, FAKE, file] }),
    prompts: () => readLines(log).filter((l) => "text" in l),
    pids: () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : [])),
    dir,
  };
}

/** Every process the fake started (the agent, its MCP servers, its tools) is gone once the step is over. */
async function assertNoLeaks(agent: ReturnType<typeof fakeAgent>) {
  const pids = agent.pids();
  assert.ok(pids.length > 0, "the fake logged its pids");
  for (let i = 0; i < 20 && pids.some(alive); i++) await wait(100);
  assert.deepEqual(pids.filter(alive), [], "processes left after the session closed");
}

const scenario = (name: string) => {
  const s = shared.sessions.find((x) => x.name === name);
  if (!s) throw new Error(`no shared scenario ${name}`);
  return s;
};

async function runOneStep(session: SessionScript, options: Record<string, unknown> = {}) {
  const agent = fakeAgent([session]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const def = {
    name: "one",
    options: { version: 1, payload: Schema.Unknown },
    body: () => host.agent("a", { project: agent.dir, brief: session.brief ?? "Do it.", returns: RETURNS, ...options }) as Effect.Effect<unknown, unknown>,
  };
  const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: agent.backend }));
  const step = detail.steps.find((s) => s.name === "a")!;
  await assertNoLeaks(agent);
  return { detail, step, transcript: readLines(join(runsDir, "r", "steps", "a.jsonl")), prompts: agent.prompts(), runsDir };
}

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
  assert.deepEqual(transcript.map((l) => l.kind), ["agent", "session", "prompt", "agent_message_chunk", "tool_call", "tool_call_update", "usage_update", "submitted"]);
  assert.equal(transcript[0].info.name, "fake-acp");
  assert.equal(transcript[3].content.text, "Did the work.");
  assert.equal(transcript[4].toolKind, "other");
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
  assert.deepEqual(transcript.map((l) => l.kind), ["agent", "session", "prompt", "agent_message_chunk", "usage_update"]);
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
    runners.push(child);
    return child;
  };
  try {
    const first = runner();
    for (let i = 0; i < 200 && prompts().length < 2; i++) await wait(50);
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
    let out = "";
    second.stdout!.on("data", (d) => (out += d));
    second.stderr!.on("data", (d) => (out += d));
    const [code] = await once(second, "exit");
    assert.equal(code, 0, out);
    for (let i = 0; i < 20 && pids().some(alive); i++) await wait(100);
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
