import assert from "node:assert/strict";
import test from "node:test";
import type { Flow, FlowNode } from "../src/model/flow.ts";
import type { RunStep } from "../src/model/run.ts";
import { caughtErrorOf, childRunOf, cleanError, failingStep, isOwnStep, lastLines, lastStep, stepFailure, stepOutput, transcriptText } from "../web/src/failure.ts";

const at = "2026-12-12T10:00:00.000Z";
const step = (over: Partial<RunStep>): RunStep => ({ name: "s", kind: "step", status: "completed", attempts: 1, detail: null, threadId: null, result: null, startedAt: at, endedAt: at, ...over });

const build: FlowNode = { id: "build", kind: "command", name: "Build", command: "npm test" };
const pick: FlowNode = { id: "pick", kind: "condition", name: "Pick", rules: [{ name: "r", matches: "(a+)+$", exit: "yes" }] } as FlowNode;
const fix: FlowNode = { id: "fix", kind: "agent", name: "Fix", prompt: "Fix it.", exits: [{ id: "done", name: "Done" }] };
const sub: FlowNode = { id: "impl", kind: "subflow", name: "Implement", flow: "child" } as FlowNode;
const flowOf = (edges: Flow["edges"]): Flow => ({ format: "agentflows/v1", id: "f", name: "F", version: 1, inputs: [], project: "/p", start: ["build"], nodes: [build, pick, fix, sub], edges });
const running = { status: "running" } as const;
const stopped = { status: "stopped" } as const;

test("the last lines of a log keep its end, drop trailing blank lines and say whether earlier lines were cut", () => {
  const log = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n\n";
  assert.deepEqual(lastLines(log, 3), { text: "line 18\nline 19\nline 20", cut: true });
  assert.deepEqual(lastLines("one\ntwo", 3), { text: "one\ntwo", cut: false });
  assert.deepEqual(lastLines("  \n"), { text: "", cut: false });
});

test("a command that exits non-zero failed when no edge leaves its fail exit, with its output as the log", () => {
  const s = step({ name: "build", result: { code: 2, output: "compiling\nerror TS2322: bad type\n" } });
  assert.deepEqual(stepFailure(flowOf([]), build, s, running, false), { error: "Exit code 2", log: { kind: "output", text: "compiling\nerror TS2322: bad type\n" } });
});

test("a command whose fail exit the flow handles is not a failure, unless the run stopped at it", () => {
  const flow = flowOf([{ from: "build", exit: "fail", to: "fix" }]);
  const s = step({ name: "build", result: { code: 1, output: "1 test failed" } });
  assert.equal(stepFailure(flow, build, s, running, true), null);
  assert.equal(stepFailure(flow, build, s, stopped, false), null);
  assert.equal(stepFailure(flow, build, s, stopped, true)?.error, "Exit code 1");
  assert.equal(stepFailure(flowOf([]), build, step({ name: "build", result: { code: 0, output: "ok" } }), running, false), null);
});

test("a condition that failed shows its error and says it keeps no output", () => {
  const s = step({ name: "pick", status: "failed", detail: 'rule "r": the matches pattern /(a+)+$/ took over 1 s' });
  const f = stepFailure(flowOf([]), pick, s, stopped, true);
  assert.equal(f?.error, 'rule "r": the matches pattern /(a+)+$/ took over 1 s');
  assert.equal(f?.log.kind, "none");
  assert.equal(stepFailure(flowOf([]), pick, step({ name: "pick", result: "yes" }), running, false), null);
});

test("a failed agent step, on the runner or T3, shows its error and points at its transcript", () => {
  const s = step({ name: "fix", kind: "agent", status: "failed", detail: "the agent's turn was stopped: it was not done after 30s", threadId: "workflow:abc" });
  assert.deepEqual(stepFailure(flowOf([]), fix, s, stopped, true), { error: "the agent's turn was stopped: it was not done after 30s", log: { kind: "transcript" } });
  assert.equal(stepFailure(flowOf([]), fix, step({ name: "fix", kind: "agent", status: "failed" }), stopped, true)?.error, "no error was given");
  assert.equal(stepFailure(flowOf([]), fix, step({ name: "fix", kind: "agent", result: { value: { exit: "done", message: "ok" } } }), running, false), null);
});

test("a subflow that did not complete shows why, and its log is the subflow run", () => {
  const runner = step({ name: "impl", result: { outcome: "failed", reason: '"Build" failed' } });
  assert.deepEqual(stepFailure(flowOf([]), sub, runner, stopped, true, "r.impl"), { error: 'The subflow failed: "Build" failed', log: { kind: "child", runId: "r.impl" } });
  const t3 = step({ name: "impl", status: "failed", detail: "child run cancelled" });
  assert.equal(stepFailure(flowOf([]), sub, t3, stopped, true)?.error, "The subflow failed: child run cancelled");
  assert.equal(stepFailure(flowOf([]), sub, step({ name: "impl", result: { outcome: "completed", value: { ending: "ok" } } }), running, false), null);
});

test("a subflow run's failing step is its last failed step, skipping T3's launch and retry bookkeeping, and its output reads per kind", () => {
  const steps = [
    step({ name: "build", result: { code: 1, output: "boom" } }),
    step({ name: "fix", kind: "agent", status: "failed", detail: "timed out" }),
    step({ name: "fix/outcome", status: "failed", detail: "cancelled" }),
  ];
  assert.equal(failingStep(steps)?.name, "fix");
  assert.equal(failingStep([steps[0]])?.name, "build");
  assert.equal(stepOutput(steps[0]), "exit code 1\nboom");
  assert.equal(stepOutput(steps[1]), "timed out");
  assert.equal(stepOutput(step({ result: { exit: "done", value: { message: "said this" } } })), "said this");
});

test("a transcript reads as plain text, one line per entry, notes without a speaker", () => {
  assert.equal(
    transcriptText([
      { who: "prompt", text: "Do it.", at },
      { who: "agent", text: "Working\n", at },
      { who: "note", text: "Cancel sent", at },
    ]),
    "prompt: Do it.\nagent: Working\nCancel sent",
  );
});

test("an error the runner journals as an Effect cause reads as its message alone", () => {
  assert.equal(cleanError("Cause([Fail(Error: the agent's turn was stopped: it was not done after 30s)])"), "the agent's turn was stopped: it was not done after 30s");
  assert.equal(cleanError("Cause([Die(boom)])"), "boom");
  assert.equal(cleanError("plain error"), "plain error");
  const s = step({ name: "fix", kind: "agent", status: "failed", detail: "Cause([Fail(Error: Internal error)])" });
  assert.equal(stepFailure(flowOf([]), fix, s, stopped, true)?.error, "Internal error");
  const sub1 = step({ name: "impl", result: { outcome: "paused", reason: "Cause([Fail(Error: Internal error)])" } });
  assert.equal(stepFailure(flowOf([]), sub, sub1, stopped, true)?.error, "The subflow paused: Internal error");
});

test("a cause with several reasons reads as each reason's message, and text that only looks like a cause stays as it is", () => {
  assert.equal(cleanError("Cause([Fail(Error: a), Fail(Error: b)])"), "a; b");
  assert.equal(cleanError("Cause([Fail(Error: f(x) broke), Die(boom)])"), "f(x) broke; boom");
  assert.equal(cleanError("Cause([something else])"), "Cause([something else])");
});

test("a run stopped where it journaled its last step, so a handled fail exit earlier in the run is not flagged as the stop", () => {
  const flow = flowOf([{ from: "build", exit: "fail", to: "fix" }]);
  const build1 = step({ name: "build", result: { code: 1, output: "1 test failed" } });
  const steps = [build1, step({ name: "fix", kind: "agent", result: { value: { exit: "done", message: "ok" } } }), step({ name: "fix/outcome", result: { ok: true } })];
  assert.equal(lastStep(steps)?.name, "fix");
  // failingStep, for a subflow's log, falls back to the command; the stop check must not.
  assert.equal(failingStep(steps.slice(0, 1))?.name, "build");
  assert.equal(stepFailure(flow, build, build1, stopped, lastStep(steps)?.name === "build"), null);
});

test("each visit of a subflow step reads its own subflow run, under its own name or T3's launch step, never another visit's", () => {
  const children = [
    { runId: "r.impl", step: "impl" },
    { runId: "r.impl_2", step: "impl#2/start" },
  ];
  assert.equal(childRunOf(children, "impl"), "r.impl");
  assert.equal(childRunOf(children, "impl#2"), "r.impl_2");
  assert.equal(childRunOf(children, "impl#3"), null);
});

test("a result with output but no exit code reads as the output alone", () => {
  assert.equal(stepOutput(step({ result: { output: "just text" } })), "just text");
});

test("an agent attempt the run caught into its failed exit after retries shows the error its outcome journaled", () => {
  const steps = [
    step({ name: "fix", kind: "agent", status: "failed", detail: "timed out" }),
    step({ name: "fix/outcome", result: { ok: false, error: "timed out" } }),
    step({ name: "fix/attempt-2", kind: "agent", status: "completed" }),
    step({ name: "fix/attempt-2/outcome", result: { ok: false, error: "Cause([Fail(Error: Internal error)])" } }),
  ];
  assert.equal(caughtErrorOf(steps, "fix/attempt-2"), "Cause([Fail(Error: Internal error)])");
  assert.equal(caughtErrorOf(steps, "fix/attempt-3"), null);
  assert.equal(caughtErrorOf([step({ name: "fix/outcome", result: { ok: true } })], "fix"), null);
  const f = stepFailure(flowOf([]), fix, steps[2], running, false, null, caughtErrorOf(steps, "fix/attempt-2"));
  assert.deepEqual(f, { error: "Internal error", log: { kind: "transcript" } });
});

test("permission questions and T3's bookkeeping rows are not a step of their own, so they get no failure block", () => {
  assert.deepEqual(["fix", "fix#2", "fix/attempt-2", "fix/permission-1", "fix/attempt-2/permission-1", "fix/outcome", "impl/start"].map(isOwnStep), [true, true, true, false, false, false, false]);
});
