import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRunSource } from "../src/server/run-source.ts";
import { simRuns } from "../src/server/sim-runs.ts";
import { t3Runs, type T3Deps } from "../src/server/t3-runs.ts";
import { memoryRun } from "./memory-runs.ts";

test("the sim adapter lists top-level runner runs and finds each run's direct children", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-runs-"));
  const save = (runId: string, over: object) => {
    mkdirSync(join(runsDir, runId));
    writeFileSync(join(runsDir, runId, "run.json"), JSON.stringify(memoryRun({ runId, ...over })));
  };
  save("sim-a", { input: { ticket: "42" } });
  save("sim-a.1", { parentRunId: "sim-a", parentStep: "implement" });
  save("sim-a.1.1", { parentRunId: "sim-a.1", parentStep: "build" });
  mkdirSync(join(runsDir, "plans"));
  const sim = simRuns(runsDir);
  assert.deepEqual((await sim.list()).runs.map((r) => [r.run.runId, r.input]), [["sim-a", { ticket: "42" }]]);
  assert.deepEqual((await sim.detail("sim-a")).children, [{ runId: "sim-a.1", step: "implement" }]);
  assert.deepEqual([sim.has("sim-a.1"), sim.has("plans"), sim.has("t3-run")], [true, false, false]);
  await assert.rejects(sim.cancel("sim-a", "Wrong ticket."), /not started by the Flows runner/);
});

/** A `t3` CLI that answers from canned JSON per command and records what it was asked. */
function fakeT3(answers: Record<string, unknown>, over: Partial<T3Deps> = {}) {
  const calls: string[][] = [];
  const deps: T3Deps = {
    cli: async (args) => {
      calls.push(args);
      const key = args.slice(0, 2).join(" ");
      if (!(key in answers)) throw new Error(`t3 ${args.join(" ")}: unexpected`);
      return JSON.stringify(answers[key]);
    },
    connected: () => true,
    runInputs: () => new Map([["t-1", { ticket: "42" }]]),
    logDir: mkdtempSync(join(tmpdir(), "flows-t3log-")),
    ...over,
  };
  return { adapter: t3Runs(deps), calls, logDir: deps.logDir };
}

const flowRun = (over: object) => ({ workflow: "flow-x", title: "X", status: "running", detail: null, result: null, startedAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...over });

test("the T3 adapter lists top-level Flows runs with their inputs and which children ended", async () => {
  const list = [
    flowRun({ id: "t-1" }),
    flowRun({ runId: "t-2", parentRunId: "t-1", parentStep: "build/start", endedAt: "2026-12-01T10:05:00Z" }),
    flowRun({ runId: "other", workflow: "someone-elses" }),
  ];
  const { adapter } = fakeT3({ "workflow list": list });
  const { runs, childEnded } = await adapter.list();
  assert.deepEqual(runs.map((r) => [r.run.runId, r.input]), [["t-1", { ticket: "42" }]]);
  assert.deepEqual([...childEnded], ["t-1/build/start"]);
  assert.deepEqual((await fakeT3({}, { connected: () => false }).adapter.list()).runs, []);
});

test("the T3 adapter folds questions, choice details, children and inputs into a run's detail", async () => {
  const show = {
    run: flowRun({ runId: "t-1", parentRunId: null, parentStep: null, endedAt: null }),
    steps: [
      { name: "investigate", kind: "agent", status: "completed", threadId: "7" },
      { name: "answer", kind: "ask", status: "running", threadId: null },
      { name: "build/start", kind: "step", status: "completed", threadId: null },
    ],
  };
  const questions = [{ runId: "t-1", name: "answer", request: { title: "Fix?", choices: ["yes", "no"], choiceDetails: [{ value: "no", requireReason: true }] } }];
  const { adapter } = fakeT3({ "workflow show": show, "workflow questions": questions, "workflow list": { runs: [flowRun({ id: "t-2", parentRunId: "t-1", parentStep: "build" })] } });
  const detail = await adapter.detail("t-1");
  assert.deepEqual(detail.steps[1].request?.choices, [{ value: "yes" }, { value: "no", requireReason: true }]);
  assert.deepEqual(detail.children, [{ runId: "t-2", step: "build" }]);
  assert.deepEqual(detail.run.input, { ticket: "42" });
});

test("the T3 adapter refuses a run id that starts with - or holds other characters before any t3 call", async () => {
  const { adapter, calls } = fakeT3({ "workflow show": {}, "workflow signal": {}, "workflow cancel": {} });
  const source = createRunSource([adapter]);
  for (const runId of ["--help", "-h", ".hidden", "a/../b", "a b", "a;b", ""]) {
    assert.equal(adapter.has(runId), false, runId);
    await assert.rejects(async () => source.detail(runId), { status: 404 });
    await assert.rejects(async () => source.cancel(runId, "x"), { status: 404 });
    await assert.rejects(async () => adapter.detail(runId), { status: 404 });
    await assert.rejects(async () => adapter.answer(runId, "answer", { choice: "no" }), { status: 404 });
    await assert.rejects(async () => adapter.cancel(runId, "x"), { status: 404 });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(["t-1", "t3-ask-1", "run_2:step.3", "0b9e"].map(adapter.has), [true, true, true, true]);
});

test("the T3 adapter answers and cancels through the CLI, and logs each state a canvas showed once", async () => {
  const { adapter, calls, logDir } = fakeT3({ "workflow signal": {}, "workflow cancel": {} });
  await adapter.answer("t-1", "answer", { choice: "no", reason: "Not ours." });
  await adapter.cancel("t-1", "Wrong ticket.");
  assert.deepEqual(calls, [
    ["workflow", "signal", "--run", "t-1", "--wait", "answer", "--", '{"choice":"no","reason":"Not ours."}'],
    ["workflow", "cancel", "--reason", "Wrong ticket.", "--", "t-1"],
  ]);
  const shown = memoryRun({ runId: "t-1" }, [{ name: "investigate", status: "running" }]);
  adapter.shown!(shown);
  adapter.shown!(shown);
  adapter.shown!({ ...shown, run: { ...shown.run, status: "completed" } });
  const log = readFileSync(join(logDir, "t-1", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).status);
  assert.deepEqual(log, ["running", "completed"]);
});
