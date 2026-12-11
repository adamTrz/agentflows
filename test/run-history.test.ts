// The run view's right pane (#330): the summary card and History, newest first, one entry per step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { HandoffEntry, RunStep, RunView } from "../src/model/run.ts";
import { entryKeyOf, historyItems, lastAttempt, openAtFirst, paneScrollTop, runSummary, stepKey, visitsOf } from "../web/src/run-history.ts";

const flow = JSON.parse(readFileSync(new URL("../flows/investigate-and-decide.flow.json", import.meta.url), "utf8")) as Flow;

const step = (name: string, minute: number, over: Partial<RunStep> = {}): RunStep => ({
  name,
  kind: "agent",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  result: null,
  startedAt: `2026-12-11T10:${String(minute).padStart(2, "0")}:00Z`,
  endedAt: `2026-12-11T10:${String(minute + 1).padStart(2, "0")}:00Z`,
  ...over,
});
const finished = (handoffs: HandoffEntry[] = []): Pick<RunView, "run" | "steps" | "handoffs"> => ({
  run: { runId: "r1", workflow: "w", version: 1, title: "Investigate and decide: CSV export · acme-app", status: "completed", detail: null, result: { ending: "planned", message: "Decision log and spec written." }, parentRunId: null, parentStep: null, startedAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:41:00Z", endedAt: "2026-12-11T10:41:00Z" },
  steps: [
    step("investigate", 1),
    step("grill", 5),
    step("answer", 10, { kind: "ask" }),
    step("grill#2", 12),
    step("write-up", 20),
    step("review", 30, { kind: "ask" }),
    step("planned", 40, { kind: "step" }),
  ],
  handoffs,
});
const handoffs: HandoffEntry[] = [
  { target: "claude", threadId: null, at: "2026-12-11T11:27:00Z" },
  { target: "copilot", threadId: null, at: "2026-12-11T11:28:00Z" },
  { target: "t3", threadId: "thr_8f2c41", at: "2026-12-11T11:52:00Z" },
];

test("History lists the hand-offs newest first, then the ending, the steps by their latest run, and the start last", () => {
  const items = historyItems(flow, finished(handoffs));
  assert.deepEqual(
    items.map((i) => (i.kind === "handoff" ? `handoff ${i.app}` : i.kind === "step" ? `step ${i.nodeId}` : i.kind === "end" ? `end ${i.ending}` : "start")),
    ["handoff T3 Code", "handoff GitHub Copilot", "handoff Claude", "end Planned", "step review", "step write-up", "step grill", "step answer", "step investigate", "start"],
  );
  const newest = items.filter((i) => i.kind === "handoff" && i.newest);
  assert.equal(newest.length, 1);
  assert.equal(newest[0].kind === "handoff" && newest[0].handoff.threadId, "thr_8f2c41");
});

test("a step that ran more than once is one entry, placed by its latest run, and lists each run", () => {
  const grill = historyItems(flow, finished()).filter((i) => i.kind === "step" && i.nodeId === "grill");
  assert.equal(grill.length, 1);
  assert.equal(grill[0].key, stepKey("grill"));
  assert.equal(grill[0].at, "2026-12-11T10:12:00Z");
  assert.deepEqual(visitsOf(grill[0].kind === "step" ? grill[0].runs : []).map((v) => v.map((s) => s.name)), [["grill"], ["grill#2"]]);
});

test("a retried attempt and its permission question belong to the run they were part of", () => {
  const runs = [step("grill", 1), step("grill#2/attempt-1", 3, { status: "failed" }), step("grill#2/attempt-2/permission-1", 4, { kind: "ask" }), step("grill#2/attempt-2", 4)];
  assert.deepEqual(visitsOf(runs).map((v) => v.length), [1, 3]);
});

test("the end node is the ending entry, not a step, and an open run has no ending entry", () => {
  const items = historyItems(flow, finished());
  assert.ok(!items.some((i) => i.kind === "step" && i.nodeId === "planned"));
  const open = finished();
  open.run = { ...open.run, status: "running", result: null, endedAt: null };
  assert.ok(!historyItems(flow, open).some((i) => i.kind === "end"));
});

test("an ended run opens its newest hand-off; a run that waits on you opens the step it waits on", () => {
  const ended = finished(handoffs);
  assert.deepEqual(openAtFirst(historyItems(flow, ended), ended), [historyItems(flow, ended)[0].key]);
  assert.deepEqual(openAtFirst(historyItems(flow, finished()), finished()), []);
  const waiting = finished();
  waiting.run = { ...waiting.run, status: "waiting", result: null, endedAt: null };
  waiting.steps = [step("investigate", 1), step("grill", 5), step("answer", 10, { kind: "ask", status: "running", endedAt: null })];
  assert.deepEqual(openAtFirst(historyItems(flow, waiting), waiting), [stepKey("answer")]);
});

test("the summary card says how the run stands: its ending, the question that waits, the step that runs, or why it stopped", () => {
  const run = finished();
  assert.deepEqual(runSummary(flow, run), { tone: "good", kicker: "Ended", headline: "Planned" });
  const waiting = { ...run, run: { ...run.run, status: "waiting" as const, result: null }, steps: [step("answer", 10, { kind: "ask", status: "running" })] };
  assert.deepEqual(runSummary(flow, waiting), { tone: "wait", kicker: "Needs you", headline: "Your answer" });
  const running = { ...run, run: { ...run.run, status: "running" as const, result: null }, steps: [step("grill", 5, { status: "running" })] };
  assert.deepEqual(runSummary(flow, running), { tone: "busy", kicker: "Running", headline: "Grill" });
  const stopped = { ...run, run: { ...run.run, status: "stopped" as const, result: null, detail: "Grill failed: the agent exited\nmore" } };
  assert.deepEqual(runSummary(flow, stopped), { tone: "bad", kicker: "Stopped", headline: "Grill failed: the agent exited" });
  const paused = { ...run, run: { ...run.run, status: "paused" as const, result: null }, steps: [step("grill", 5, { status: "running" })] };
  assert.equal(runSummary(flow, paused).kicker, "Paused");
});

test("a canvas click scrolls only the pane, putting the entry a third of the way down it", () => {
  assert.equal(paneScrollTop({ top: 90, scrollTop: 0, clientHeight: 600 }, 890), 600);
  assert.equal(paneScrollTop({ top: 90, scrollTop: 400, clientHeight: 600 }, 100), 210);
  assert.equal(paneScrollTop({ top: 90, scrollTop: 0, clientHeight: 600 }, 120), 0);
});

test("a canvas click on the end node the run ended at opens the ending's entry; any other node opens its step's", () => {
  const run = finished();
  assert.equal(entryKeyOf("planned", run), "end");
  assert.ok(historyItems(flow, run).some((i) => i.key === "end"));
  assert.equal(entryKeyOf("grill", run), stepKey("grill"));
  assert.equal(entryKeyOf("abandoned", run), stepKey("abandoned"));
});

test("a step row reads its last attempt, not a permission question journaled after it", () => {
  const runs = [step("grill#2/attempt-1", 3, { status: "failed" }), step("grill#2/attempt-2", 4, { status: "running", endedAt: null }), step("grill#2/attempt-2/permission-1", 5, { kind: "ask" })];
  assert.equal(lastAttempt(runs).name, "grill#2/attempt-2");
  assert.equal(lastAttempt([step("grill/attempt-1/permission-1", 1, { kind: "ask" })]).name, "grill/attempt-1/permission-1");
});
