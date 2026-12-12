// Retries and the failed exit on agent and command nodes (#74), on the Flows runner with the sim backend.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Effect, Option, Schema } from "effect";
import { compileFlow } from "../src/compiler/compile.ts";
import { exitsOf, type CommandNode, type Flow, type FlowNode } from "../src/model/flow.ts";
import type { RunDetail, RunStep } from "../src/model/run.ts";
import { checkReadiness, validateFlow } from "../src/model/validate.ts";
import { answerQuestion } from "../src/runner/host.ts";
import { simulate } from "../src/sim/run.ts";
import { failedAttemptSteps, nodeRuns, shownExitOfStep, toReactFlow } from "../web/src/graph.ts";
import { agentNode, byName, done, fail, flowOf, run, step, stepsOf, toGaveUp, toOk } from "./retry-flows.ts";

test("an agent node with retries: N is tried up to N+1 times, each attempt journaled under its own name", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(flowOf(agentNode({ retries: 2 }), [toOk]), { agents: { try: [fail("first broke"), fail("second broke"), done("third worked")] } }, runsDir, "r1");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.deepEqual(detail.run.result, { ending: "ok", message: "third worked" });
  assert.deepEqual(
    stepsOf(detail, "try").map((s) => [s.name, s.status]),
    [
      ["try/outcome", "completed"],
      ["try", "failed"],
      ["try/attempt-2/outcome", "completed"],
      ["try/attempt-2", "failed"],
      // The last attempt with no failed exit wired runs bare, as every agent step did before.
      ["try/attempt-3", "completed"],
    ],
  );
  const steps = byName(detail);
  assert.deepEqual(steps.get("try/outcome")!.result, { ok: false, error: "first broke" });
  assert.deepEqual(steps.get("try/attempt-2/outcome")!.result, { ok: false, error: "second broke" });
  // Each attempt keeps its own transcript.
  for (const name of ["try", "try/attempt-2", "try/attempt-3"]) assert.ok(existsSync(join(runsDir, "r1", "steps", `${name}.jsonl`)), name);
});

test("a wired failed exit is taken after the last failed attempt, with the error and the incoming message", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]), { agents: { try: [fail("boom"), fail("boom again")] } }, runsDir, "r1");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const result = detail.run.result as { ending: string; message: string };
  assert.equal(result.ending, "gave-up");
  assert.match(result.message, /^"Try" failed after 2 attempts: boom again\n\n---\n/);
  assert.deepEqual(
    stepsOf(detail, "try").map((s) => s.name),
    ["try/outcome", "try", "try/attempt-2/outcome", "try/attempt-2"],
  );
  // The canvas shows the failed exit as taken, and the node's one visit.
  const flow = flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]);
  const view = toReactFlow(flow, new Map([[flow.id, flow]]), { detail: detail as never, t3Cli: false });
  const taken = (view.nodes.find((n) => n.id === "try")!.data as { takenExits: Set<string> }).takenExits;
  assert.ok(taken.has("try/failed"));
  assert.ok(!taken.has("try/done"));
  assert.equal(nodeRuns(flow, detail as never).get("try")!.visits, 1);
  assert.equal(nodeRuns(flow, detail as never).get("try")!.status, "completed", "the failed exit handled the failure");
  // The Inspector timeline shows "→ failed" on the final attempt only, like any other exit (#212).
  const failed = failedAttemptSteps(detail.steps);
  assert.deepEqual(
    detail.steps.filter((s) => s.name === "try" || s.name === "try/attempt-2").map((s) => [s.name, shownExitOfStep(flow.nodes[0], s, failed)]),
    [["try", undefined], ["try/attempt-2", "failed"]],
  );
});

test("the Inspector shows the failed exit on a caught attempt, not on its permission question, and other exits as before", () => {
  const node = agentNode();
  const caught = [step("try/outcome", "completed", "step", { ok: false, error: "x" }), step("try/permission-1", "failed", "ask"), step("try", "failed")];
  const failed = failedAttemptSteps(caught);
  assert.deepEqual(caught.map((s) => shownExitOfStep(node, s, failed)), [undefined, undefined, "failed"]);
  // A step that failed with no caught outcome took no exit; a completed one shows its own.
  assert.equal(shownExitOfStep(node, step("try", "failed"), new Set()), undefined);
  assert.equal(shownExitOfStep(node, step("try", "completed", "agent", { value: { exit: "done" } }), new Set()), "done");
});

test("on the canvas, a retried attempt's failure and its open permission question do not mark the node as failed", () => {
  const flow = flowOf(agentNode({ retries: 1 }), [toOk]);
  const steps = [
    step("try/outcome", "completed", "step", { ok: false, error: "x" }),
    step("try/permission-1", "failed", "ask"),
    step("try", "failed"),
    step("try/attempt-2", "completed", "agent", { value: { exit: "done", message: "m" } }),
  ];
  const detail = { run: {}, steps } as never;
  assert.equal(nodeRuns(flow, detail).get("try")!.status, "completed");
  assert.equal(nodeRuns(flow, detail).get("try")!.visits, 1, "attempts and permission questions are not visits");
  // Without the retry, the same failure is the node's.
  assert.equal(nodeRuns(flow, { run: {}, steps: steps.slice(1, 3) } as never).get("try")!.status, "failed");
});

test("a wired failed exit with no retries takes one attempt; a success never takes it", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const flow = flowOf(agentNode(), [toOk, toGaveUp]);
  const failed = await run(flow, { agents: { try: [fail("nope")] } }, runsDir, "r1");
  assert.equal((failed.run.result as { ending: string; message: string }).ending, "gave-up");
  assert.match((failed.run.result as { message: string }).message, /^"Try" failed after 1 attempt: nope/);
  const passed = await run(flow, { agents: { try: [done("fine")] } }, runsDir, "r2");
  assert.deepEqual(passed.run.result, { ending: "ok", message: "fine" });
  assert.deepEqual(stepsOf(passed, "try").map((s) => s.name), ["try/outcome", "try"]);
});

test("unwired and with no retries, a failure pauses the run under the same step name as before, and a resume runs it again", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const flow = flowOf(agentNode(), [toOk]);
  const paused = await run(flow, { agents: { try: [fail("broken")] } }, runsDir, "r1");
  assert.equal(paused.run.status, "paused");
  assert.deepEqual(stepsOf(paused, "try").map((s) => [s.name, s.status]), [["try", "failed"]]);
  const resumed = await run(flow, { agents: { try: [done("fixed")] } }, runsDir, "r1");
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));
  assert.deepEqual(stepsOf(resumed, "try").map((s) => [s.name, s.status, s.attempts]), [["try", "completed", 2]]);
});

test("unwired, a failure after the last retry pauses the run; a resume runs only that last attempt again", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const flow = flowOf(agentNode({ retries: 1 }), [toOk]);
  const paused = await run(flow, { agents: { try: [fail("one"), fail("two")] } }, runsDir, "r1");
  assert.equal(paused.run.status, "paused");
  assert.match(String(paused.run.detail), /two/);
  const resumed = await run(flow, { agents: { try: [done("three")] } }, runsDir, "r1");
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));
  const steps = byName(resumed);
  assert.deepEqual([steps.get("try")!.status, steps.get("try")!.attempts], ["failed", 1], "the first attempt did not run again");
  assert.deepEqual([steps.get("try/attempt-2")!.status, steps.get("try/attempt-2")!.attempts], ["completed", 2]);
});

test("a resume after a crash mid-retry does not repeat a finished attempt", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const flow = flowOf(agentNode({ retries: 2 }), [toOk, toGaveUp]);
  // The second attempt hangs until the runner is killed.
  const first = run(flow, { agents: { try: [fail("first broke"), done("never", 60_000)] } }, runsDir, "r1");
  const runFile = join(runsDir, "r1", "run.json");
  const attempt2Running = () => {
    if (!existsSync(runFile)) return false;
    const detail: RunDetail = JSON.parse(readFileSync(runFile, "utf8"));
    return detail.steps.some((s) => s.name === "try/attempt-2" && s.status === "running" && s.threadId);
  };
  while (!attempt2Running()) await new Promise((r) => setTimeout(r, 50));
  process.kill(JSON.parse(readFileSync(join(runsDir, "r1", "lock"), "utf8")).pid, "SIGKILL");
  await first;
  // A fresh script: had the first attempt run again, it would now succeed as "try".
  const resumed = await run(flow, { agents: { try: [done("resumed")] } }, runsDir, "r1");
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));
  assert.deepEqual(resumed.run.result, { ending: "ok", message: "resumed" });
  const steps = byName(resumed);
  assert.deepEqual([steps.get("try")!.status, steps.get("try")!.attempts], ["failed", 1]);
  assert.deepEqual(steps.get("try/outcome")!.result, { ok: false, error: "first broke" });
  assert.equal(steps.get("try/attempt-2")!.status, "completed");
  assert.ok(!steps.has("try/attempt-3"));
});

test("a command node retries a non-zero exit code, waiting retryDelay between attempts; the last code picks the exit", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const counter = join(mkdtempSync(join(tmpdir(), "t3f-counter-")), "n");
  const command = (retries: number, passFrom: number): CommandNode => ({
    id: "try",
    kind: "command",
    name: "Try",
    command: `n=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'; echo "try $n"; [ "$n" -ge ${passFrom} ]`,
    retries,
    retryDelay: "1 second",
  });
  const edges = [
    { from: "try", exit: "pass", to: "ok" },
    { from: "try", exit: "fail", to: "gave-up" },
  ];
  const passed = await run(flowOf(command(3, 3), edges), { agents: {} }, runsDir, "r1");
  assert.equal(passed.run.status, "completed", String(passed.run.detail));
  assert.equal((passed.run.result as { ending: string }).ending, "ok");
  assert.match((passed.run.result as { message: string }).message, /try 3\n\nexit code 0 \(attempt 3 of 4\)\n\$ /);
  assert.deepEqual(
    stepsOf(passed, "try").map((s) => [s.name, (s.result as { code?: number } | null)?.code ?? s.result]),
    [
      ["try", 1],
      ["try/attempt-2/wait", "1 second"],
      ["try/attempt-2", 1],
      ["try/attempt-3/wait", "1 second"],
      ["try/attempt-3", 0],
    ],
  );
  const steps = stepsOf(passed, "try");
  assert.ok(Date.parse(steps[2].startedAt) - Date.parse(steps[0].endedAt!) >= 900, "waited about a second before the retry");
  // The canvas takes only the last attempt's exit.
  const flow = flowOf(command(3, 3), edges);
  const taken = (toReactFlow(flow, new Map([[flow.id, flow]]), { detail: passed as never, t3Cli: false }).nodes.find((n) => n.id === "try")!.data as { takenExits: Set<string> }).takenExits;
  assert.deepEqual([...taken].filter((x) => x.startsWith("try/")), ["try/pass"]);
  assert.equal(nodeRuns(flow, passed as never).get("try")!.status, "completed");

  const exhausted = await run(flowOf({ ...command(1, 99), retryDelay: undefined }, edges), { agents: {} }, runsDir, "r2");
  assert.equal((exhausted.run.result as { ending: string }).ending, "gave-up");
  assert.deepEqual(stepsOf(exhausted, "try").map((s) => s.name), ["try", "try/attempt-2"]);
});

test("check validates retries and retryDelay; agent nodes get a failed exit unless they list their own", () => {
  const issues = (node: FlowNode) => validateFlow(flowOf(node, [])).map((i) => `${i.code} ${i.path}`);
  assert.deepEqual(issues(agentNode({ retries: 3, retryDelay: "30 seconds" })), []);
  assert.deepEqual(issues(agentNode({ retries: -1 })), ["invalid_retries nodes[0].retries"]);
  assert.deepEqual(issues(agentNode({ retries: 1.5 })), ["invalid_retries nodes[0].retries"]);
  assert.deepEqual(issues(agentNode({ retries: 11 })), ["invalid_retries nodes[0].retries"]);
  assert.deepEqual(issues(agentNode({ retries: "2" as never })), ["invalid_retries nodes[0].retries"]);
  assert.deepEqual(issues(agentNode({ retryDelay: "soon" })), ["invalid_duration nodes[0].retryDelay"]);
  assert.deepEqual(issues({ id: "try", kind: "command", name: "Try", command: "true", retries: -2, retryDelay: "1 minute" }), ["invalid_retries nodes[0].retries"]);

  assert.deepEqual(exitsOf(agentNode()).map((x) => x.id), ["done", "failed"]);
  const ownFailed = agentNode({ exits: [{ id: "done", name: "Done" }, { id: "failed", name: "I could not do it" }] });
  assert.deepEqual(exitsOf(ownFailed).map((x) => [x.id, x.name]), [["done", "Done"], ["failed", "I could not do it"]]);
  // Wiring the failed exit is ready; an exit the node does not have is not.
  assert.deepEqual(checkReadiness(flowOf(agentNode(), [toOk, toGaveUp])), []);
  assert.deepEqual(checkReadiness(flowOf(agentNode(), [toOk, { from: "try", exit: "crashed", to: "gave-up" }])).map((i) => i.code), ["unknown_exit"]);
});

// T3's `agent` pauses the run on a failure even when the walker catches it; `agent.try` returns the failure and the run
// goes on (#210, seen live on T3). This loads the T3 compile output with a stand-in T3 whose bare `agent` dies, so an attempt
// that may fail must go through `agent.try`, and checks the step names match the runner's.
type TryOutcome = { outcome: "done"; value: { exit: string; message: string } } | { outcome: "failed"; reason: string } | { outcome: string };
async function onFakeT3(flow: Flow, outcomes: (TryOutcome | Effect.Effect<never>)[]) {
  const steps: string[] = [];
  const bodies: ((payload: object) => Effect.Effect<unknown, unknown>)[] = [];
  const T3 = {
    workflow: (_name: string, _opts: unknown, body: (payload: object) => Effect.Effect<unknown, unknown>) => (bodies.push(body), body),
    agent: Object.assign((name: string) => Effect.die(new Error(`bare agent("${name}") would pause the run on T3`)), {
      try: (name: string) =>
        Effect.suspend(() => {
          steps.push(`agent ${name}`);
          const next = outcomes.shift()!;
          return Effect.isEffect(next) ? next : Effect.succeed({ ...next, thread: { threadId: name } });
        }),
    }),
    step: (name: string, _opts: unknown, effect: Effect.Effect<unknown>) => Effect.tap(effect, () => Effect.sync(() => steps.push(name))),
    title: () => Effect.void,
    stop: (reason: string) => Effect.fail(new Error(reason)),
    ask: () => Effect.die(new Error("no ask")),
    invoke: () => Effect.die(new Error("no invoke")),
  };
  const file = join(mkdtempSync(join(tmpdir(), "t3f-t3-")), "flow.mjs");
  writeFileSync(file, compileFlow(flow.id, new Map([[flow.id, flow]]), "t3").source);
  Object.assign(globalThis, { T3, Effect, Schema, Option });
  await import(pathToFileURL(file).href);
  const exit = await Effect.runPromiseExit(bodies.at(-1)!({}) as Effect.Effect<unknown>);
  return { result: exit._tag === "Success" ? exit.value : undefined, exit, steps };
}

test("on T3 an attempt that may fail runs as agent.try, so retries and a wired failed exit go on without pausing the run", async () => {
  const failed = (reason: string) => ({ outcome: "failed" as const, reason });
  const gaveUp = await onFakeT3(flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]), [failed("timed out"), failed("timed out again")]);
  assert.equal((gaveUp.result as { ending: string }).ending, "gave-up");
  assert.match((gaveUp.result as { message: string }).message, /^"Try" failed after 2 attempts: timed out again\n/);
  assert.deepEqual(gaveUp.steps, ["agent try", "try/outcome", "agent try/attempt-2", "try/attempt-2/outcome", "gave-up"]);

  const retried = await onFakeT3(flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]), [failed("timed out"), { outcome: "done", value: { exit: "done", message: "worked" } }]);
  assert.deepEqual(retried.result, { ending: "ok", message: "worked" });
  assert.deepEqual(retried.steps, ["agent try", "try/outcome", "agent try/attempt-2", "try/attempt-2/outcome", "ok"]);

  // As on the runner, a cancel is not a failed attempt: it spends no retry and journals no outcome.
  const cancelled = await onFakeT3(flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]), [Effect.interrupt]);
  assert.equal(cancelled.exit._tag, "Failure");
  assert.ok(cancelled.exit._tag === "Failure" && cancelled.exit.cause.reasons.some((r) => r._tag === "Interrupt"), "the run is interrupted");
  assert.deepEqual(cancelled.steps, ["agent try"]);

  // An outcome that is neither done nor failed stops the walker instead of counting as a failed attempt.
  const odd = await onFakeT3(flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]), [{ outcome: "stopped" }]);
  assert.ok(
    odd.exit._tag === "Failure" && odd.exit.cause.reasons.some((r) => r._tag === "Die" && String(r.defect).includes("neither done nor failed")),
    "the walker dies on it, as a defect, not a failed attempt",
  );
  assert.deepEqual(odd.steps, ["agent try"]);
});

test("a T3 compile accepts retries and a wired failed exit, like the runner's", () => {
  const library = (flow: Flow) => new Map([[flow.id, flow]]);
  for (const flow of [
    flowOf(agentNode({ retries: 1 }), [toOk]),
    flowOf(agentNode(), [toOk, toGaveUp]),
    flowOf({ id: "try", kind: "command", name: "Try", command: "true", retries: 2, retryDelay: "5 seconds" }, []),
  ])
    for (const engine of ["t3", "runner"] as const) assert.doesNotThrow(() => compileFlow(flow.id, library(flow), engine), `${engine}: ${flow.nodes[0].id}`);
});

test("a run journaled before #74 resumes on today's compile with the same step names, and no finished step runs again", async () => {
  // test/fixtures/pre-74-run: origin/main's morning-digest and the journal its runner left when it was killed at the
  // "choose" question, made on main before this change.
  const fixture = new URL("fixtures/pre-74-run/", import.meta.url).pathname;
  const flow: Flow = JSON.parse(readFileSync(join(fixture, "morning-digest.flow.json"), "utf8"));
  assert.deepEqual(checkReadiness(flow), [], "the pre-change flow file loads and is ready");
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  mkdirSync(join(runsDir, "pre74"));
  copyFileSync(join(fixture, "log.jsonl"), join(runsDir, "pre74", "log.jsonl"));
  const before = readFileSync(join(fixture, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const finished = before.filter((e) => e.event === "step_completed").map((e) => e.step as string);
  assert.deepEqual(finished, ["prs@0", "board@1", "bugs@2", "gathered", "digest"]);

  const timer = setInterval(() => {
    const file = join(runsDir, "pre74", "run.json");
    if (!existsSync(file)) return;
    const detail: RunDetail = JSON.parse(readFileSync(file, "utf8"));
    if (detail.steps.some((s) => s.name === "choose" && s.status === "running") && detail.run.status === "waiting") answerQuestion(runsDir, "pre74", "choose", "bug", "BUG-1");
  }, 100);
  // No agent answers: a finished agent step that ran again would fail the run.
  const resumed = await simulate(flow.id, new Map([[flow.id, flow]]), {}, { agents: {} }, runsDir, "pre74").finally(() => clearInterval(timer));
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));
  assert.equal((resumed.run.result as { ending: string }).ending, "focus-chosen");
  const steps = byName(resumed);
  for (const name of finished) assert.deepEqual([steps.get(name)?.status, steps.get(name)?.attempts], ["completed", 1], name);
  assert.ok(!resumed.steps.some((s: RunStep) => /\/(outcome|wait|attempt-\d+)$/.test(s.name)), "no retry bookkeeping in a flow without retries");
});
