// A run's token and cost total as the run page and the run list show it, and its heavy steps (#381).
import type { HeavyStep, RunCost } from "../../src/runs/run-usage.ts";
import { costLabel } from "./transcript.ts";

export const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** "12.3M tokens · $4.20": the cost only where an agent reported one, "(some n/a)" when some step reported none; blank with no total. */
export function runCostLabel(cost: RunCost | null | undefined): string {
  if (!cost) return "";
  const costs = cost.costs.map(costLabel).join(" + ");
  return `${tokens(cost.totalTokens)} tokens${costs ? ` · ${costs}${cost.costMissing ? " (some n/a)" : ""}` : ""}`;
}

/** The total's tooltip: tokens in and out over how many agent steps; the total also counts cached tokens where the agent reports them apart. */
export function runCostTitle(cost: RunCost): string {
  const steps = `${cost.steps} agent step${cost.steps === 1 ? "" : "s"}`;
  return `${tokens(cost.inputTokens)} in / ${tokens(cost.outputTokens)} out over ${steps}, subflow runs included; the total counts cached tokens too${cost.costs.length ? "" : ". No agent reported a cost"}`;
}

/** "3.3M tokens a turn, 33× the run's other turns". */
export const heavyText = (h: HeavyStep) => `${tokens(h.perTurn)} tokens a turn, ${h.times === null ? "while the run's other turns used none" : `${h.times}× the run's other turns`}`;

/** The step's heavy mark in this run, if it has one. */
export const heavyStep = (cost: RunCost | null | undefined, runId: string, step: string) => cost?.heavy.find((h) => h.runId === runId && h.step === step);
