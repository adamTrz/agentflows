// A run's token and cost total, its subflow runs' included, and the agent steps whose turns use far more than the rest
// (#381). Report only: nothing here stops a run.

/** A cost as an agent reports it. */
export type Cost = { amount: number; currency: string };

/**
 * One agent step's usage in run `runId` (the run itself or one of its subflow runs). `totalTokens` counts every token
 * the agent reported, cached ones included; `turns` counts its prompts, 0 where unknown.
 */
export type StepCost = { runId: string; step: string; turns: number; inputTokens: number; outputTokens: number; totalTokens: number; cost: Cost | null };

/** An agent step whose tokens per turn are `times` the average turn of the run's other agent steps (null when those used none). */
export type HeavyStep = { runId: string; step: string; perTurn: number; times: number | null };

/**
 * A run's total, as `GET /api/runs` and `GET /api/runs/<id>` serve it. `costs` holds one sum per currency, never added
 * across currencies (docs/guide/running.md); `costMissing` is true when some agent step reported no cost, as every T3 step does.
 */
export type RunCost = { steps: number; turns: number; inputTokens: number; outputTokens: number; totalTokens: number; costs: Cost[]; costMissing: boolean; heavy: HeavyStep[] };

/**
 * When a step counts as heavy: its tokens per turn are at least `times` the per-turn average of the run's other agent
 * steps, and at least `floor`. The step itself is left out of the average, so one huge step can't hide behind it.
 */
export const HEAVY = { times: 3, floor: 50_000 };

/** The run's total over its agent steps; null when it has none, as a simulated run or one that hasn't reached an agent step. */
export function runCost(steps: StepCost[]): RunCost | null {
  if (!steps.length) return null;
  const sum = (f: (s: StepCost) => number, of = steps) => of.reduce((n, s) => n + f(s), 0);
  const byCurrency = new Map<string, number>();
  for (const s of steps) if (s.cost) byCurrency.set(s.cost.currency, (byCurrency.get(s.cost.currency) ?? 0) + s.cost.amount);
  const timed = steps.filter((s) => s.turns > 0);
  const heavy: HeavyStep[] = [];
  for (const s of timed) {
    const rest = timed.filter((o) => o !== s);
    const restTurns = sum((o) => o.turns, rest);
    if (!restTurns) continue;
    const perTurn = s.totalTokens / s.turns;
    const average = sum((o) => o.totalTokens, rest) / restTurns;
    if (perTurn >= HEAVY.floor && perTurn >= HEAVY.times * average) heavy.push({ runId: s.runId, step: s.step, perTurn: Math.round(perTurn), times: average ? Math.round((perTurn / average) * 10) / 10 : null });
  }
  return {
    steps: steps.length,
    turns: sum((s) => s.turns),
    inputTokens: sum((s) => s.inputTokens),
    outputTokens: sum((s) => s.outputTokens),
    totalTokens: sum((s) => s.totalTokens),
    costs: [...byCurrency].map(([currency, amount]) => ({ amount, currency })),
    costMissing: steps.some((s) => !s.cost),
    heavy: heavy.sort((a, b) => b.perTurn - a.perTurn),
  };
}
