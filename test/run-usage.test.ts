import assert from "node:assert/strict";
import test from "node:test";
import { runCost, type StepCost } from "../src/runs/run-usage.ts";

const step = (s: Partial<StepCost> & { step: string }): StepCost => ({ runId: "r1", turns: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: null, ...s });

test("a run's total adds its agent steps' tokens, and its costs per currency, never across currencies", () => {
  const total = runCost([
    step({ step: "plan", turns: 2, inputTokens: 100, outputTokens: 20, totalTokens: 1200, cost: { amount: 0.5, currency: "USD" } }),
    step({ step: "build", runId: "r1.build", turns: 3, inputTokens: 300, outputTokens: 30, totalTokens: 3300, cost: { amount: 1.25, currency: "USD" } }),
    step({ step: "review", turns: 1, inputTokens: 10, outputTokens: 1, totalTokens: 11, cost: { amount: 2, currency: "EUR" } }),
  ]);
  assert.deepEqual({ ...total, heavy: undefined }, {
    steps: 3,
    turns: 6,
    inputTokens: 410,
    outputTokens: 51,
    totalTokens: 4511,
    costs: [{ amount: 1.75, currency: "USD" }, { amount: 2, currency: "EUR" }],
    costMissing: false,
    heavy: undefined,
  });
});

test("a step with no cost reported marks the run's cost as partial; a run with no agent steps has no total", () => {
  assert.equal(runCost([step({ step: "a", cost: { amount: 1, currency: "USD" } }), step({ step: "b" })])?.costMissing, true);
  assert.equal(runCost([]), null);
});

test("a step whose turns use far more than the run's other turns is marked heavy, against the others' average", () => {
  // The user's case (#381): one investigator step at 3.3M a turn among cheap ones.
  const total = runCost([
    step({ step: "investigate", turns: 10, totalTokens: 33_000_000 }),
    step({ step: "plan", turns: 4, totalTokens: 400_000 }),
    step({ step: "review", turns: 6, totalTokens: 600_000 }),
  ]);
  assert.deepEqual(total?.heavy, [{ runId: "r1", step: "investigate", perTurn: 3_300_000, times: 33 }]);
});

test("no step is heavy when they are alike, when it is cheap in absolute terms, or when it is the only step with turns", () => {
  const alike = [step({ step: "a", turns: 2, totalTokens: 400_000 }), step({ step: "b", turns: 2, totalTokens: 500_000 })];
  assert.deepEqual(runCost(alike)?.heavy, []);
  // 10x the others, but 20k a turn is below the floor.
  assert.deepEqual(runCost([step({ step: "a", turns: 1, totalTokens: 20_000 }), step({ step: "b", turns: 1, totalTokens: 2_000 })])?.heavy, []);
  assert.deepEqual(runCost([step({ step: "a", turns: 3, totalTokens: 9_000_000 }), step({ step: "b", turns: 0, totalTokens: 0 })])?.heavy, []);
});

test("a heavy step against others that used no tokens says so without a ratio", () => {
  assert.deepEqual(runCost([step({ step: "a", turns: 1, totalTokens: 100_000 }), step({ step: "b", turns: 2, totalTokens: 0 })])?.heavy, [{ runId: "r1", step: "a", perTurn: 100_000, times: null }]);
});
