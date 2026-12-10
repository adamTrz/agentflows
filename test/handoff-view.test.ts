// The run view's "Continue in <App>" dialog (#303): which app it preselects and which runs offer it.
import assert from "node:assert/strict";
import test from "node:test";
import { canHandOff, preselect } from "../web/src/handoff.ts";

const all = [
  { target: "t3" as const, available: true },
  { target: "claude" as const, available: true },
  { target: "copilot" as const, available: true },
];
const without = (gone: string) => all.map((t) => (t.target === gone ? { ...t, available: false } : t));

test("the dialog preselects the app the run was started from, so a T3-engine run gets T3 and a Copilot start gets Copilot", () => {
  assert.equal(preselect(all, "t3", "claude"), "t3");
  assert.equal(preselect(all, "copilot", "claude"), "copilot");
});

test("a browser or CLI start preselects the app used last, else the first available one", () => {
  assert.equal(preselect(all, null, "claude"), "claude");
  assert.equal(preselect(all, null, null), "t3");
  assert.equal(preselect(without("t3"), null, undefined), "claude");
});

test("an app that isn't available here is never preselected, and with none available nothing is", () => {
  assert.equal(preselect(without("copilot"), "copilot", "claude"), "claude");
  assert.equal(preselect(without("claude"), null, "claude"), "t3");
  assert.equal(preselect(all.map((t) => ({ ...t, available: false })), "t3", "t3"), null);
});

test("only a top-level run that completed at an ending offers Continue in <App>", () => {
  const run = (over: object) => ({ run: { parentRunId: null, status: "completed", result: { ending: "planned" }, ...over } }) as Parameters<typeof canHandOff>[0];
  assert.equal(canHandOff(run({})), true);
  assert.equal(canHandOff(run({ parentRunId: "run-1" })), false);
  assert.equal(canHandOff(run({ status: "stopped" })), false);
  assert.equal(canHandOff(run({ status: "cancelled" })), false);
  assert.equal(canHandOff(run({ result: null })), false);
});
