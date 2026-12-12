import assert from "node:assert/strict";
import test from "node:test";
import type { RunCost } from "../src/runs/run-usage.ts";
import { heavyStep, heavyText, runCostLabel, runCostTitle } from "../web/src/run-cost.ts";

const total = (c: Partial<RunCost> = {}): RunCost => ({ steps: 2, turns: 5, inputTokens: 12_000_000, outputTokens: 300_000, totalTokens: 12_300_000, costs: [], costMissing: true, heavy: [], ...c });

test("the run's total shows its tokens, and its cost only where an agent reported one", () => {
  assert.equal(runCostLabel(null), "");
  // T3 reports no cost.
  assert.equal(runCostLabel(total()), "12.3M tokens");
  assert.equal(runCostLabel(total({ costs: [{ amount: 4.2, currency: "USD" }], costMissing: false })), "12.3M tokens · $4.20");
  assert.equal(runCostLabel(total({ costs: [{ amount: 4.2, currency: "USD" }, { amount: 0.5, currency: "EUR" }] })), "12.3M tokens · $4.20 + EUR 0.500 (some n/a)");
  assert.equal(runCostTitle(total({ steps: 1 })), "12.0M in / 300k out over 1 agent step, subflow runs included; the total counts cached tokens too. No agent reported a cost");
});

test("a heavy step is found by its run and step, and says how far above the rest it is", () => {
  const h = { runId: "r1.build", step: "investigate", perTurn: 3_300_000, times: 33 };
  const cost = total({ heavy: [h] });
  assert.equal(heavyStep(cost, "r1.build", "investigate"), h);
  assert.equal(heavyStep(cost, "r1", "investigate"), undefined);
  assert.equal(heavyText(h), "3.3M tokens a turn, 33× the run's other turns");
  assert.equal(heavyText({ ...h, times: null }), "3.3M tokens a turn, while the run's other turns used none");
});
