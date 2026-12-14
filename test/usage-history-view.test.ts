import assert from "node:assert/strict";
import test from "node:test";
import { usageHistory, type UsageTotals } from "../src/runs/usage-history.ts";
import { chartCurrency, COLOURS, niceMax, OTHER, seriesOf, stackOf, totalCost, unpricedHint, USAGE_COMMANDS } from "../web/src/usage-history.ts";

const t = (o: Partial<UsageTotals> = {}): UsageTotals => ({ runs: 1, ms: 0, inputTokens: 0, outputTokens: 0, costs: [], unpriced: 0, ...o });

test("a cost no agent reported is unknown, never estimated, and a partly priced total counts the runs with no price", () => {
  assert.equal(totalCost(t({ runs: 0 })), "");
  assert.equal(totalCost(t({ unpriced: 1 })), "unknown");
  assert.equal(totalCost(t({ costs: [{ amount: 4.2, currency: "USD" }] })), "$4.20");
  assert.equal(totalCost(t({ runs: 5, costs: [{ amount: 4.2, currency: "USD" }], unpriced: 3 })), "$4.20 + 3 runs with no price");
  assert.equal(totalCost(t({ runs: 5, costs: [{ amount: 4.2, currency: "USD" }], unpriced: 1 })), "$4.20 + 1 run with no price");
});

test("the unknown-cost hint names each agent's own usage command, only the asked agent's when given", () => {
  assert.deepEqual(USAGE_COMMANDS.map((c) => `${c.tool} ${c.command}`), ["Claude Code /usage", "Copilot CLI /usage", "Codex /status"]);
  assert.match(unpricedHint(), /doesn't estimate one\. Check usage in the agent itself: \/usage in Claude Code, \/usage in Copilot CLI, \/status in Codex\.$/);
  assert.match(unpricedHint(["codex"]), /itself: \/status in Codex\.$/);
  // An agent with no known command still gets all three.
  assert.match(unpricedHint(["fake"]), /\/usage in Claude Code, \/usage in Copilot CLI, \/status in Codex/);
});

test("agents keep their colour slot on every range: claude, copilot, codex first, then the rest by tokens", () => {
  const now = new Date(2026, 11, 14, 12);
  const step = (agent: string, model: string, inputTokens: number) => ({ agent, model, ms: 0, inputTokens, outputTokens: 0, cost: null });
  const h = usageHistory([{ runId: "a", startedAt: new Date(2026, 11, 14, 9).toISOString(), agents: [step("fake", "m1", 900), step("codex", "m2", 10), step("claude", "m3", 5)] }], { now });
  assert.deepEqual(seriesOf(h, "agent"), ["claude", "codex", "fake"]);
  assert.deepEqual(seriesOf(h, "model"), ["m1", "m2", "m3"]);
  const today = h.buckets.at(-1)!;
  assert.deepEqual(stackOf(today, "agent", ["claude", "codex"], "tokens", "USD"), [
    { key: "claude", value: 5 },
    { key: "codex", value: 10 },
    { key: OTHER, value: 900 },
  ]);
});

test("past five series the smallest fold into Other", () => {
  const byModel = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((k, i) => [k, t({ inputTokens: 100 - i })]));
  const series = seriesOf({ ...t(), byAgent: {}, byModel }, "model");
  assert.deepEqual(series, ["a", "b", "c", "d", "e", OTHER]);
  assert.equal(series.length, COLOURS + 1);
});

test("the cost chart draws the currency with the most cost, and the axis tops out at a round number", () => {
  assert.equal(chartCurrency(t()), "USD");
  assert.equal(chartCurrency(t({ costs: [{ amount: 1, currency: "USD" }, { amount: 3, currency: "EUR" }] })), "EUR");
  assert.deepEqual([0, 0.3, 7, 12, 4_000_000].map(niceMax), [1, 0.5, 10, 20, 5_000_000]);
});
