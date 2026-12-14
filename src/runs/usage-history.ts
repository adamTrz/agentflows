// The Usage page's history (#430): runs, agent time, tokens and cost by day, week or month, split by agent and by
// model. Report only. A cost is only what an agent reported; a step that reported none counts its run as one "with no
// price", and nothing here estimates one.
import type { Cost } from "./run-usage.ts";

/** How far back the history reaches: the last 7, 30 or 90 days, or every run. */
export const RANGES = ["7d", "30d", "90d", "all"] as const;
export type UsageRange = (typeof RANGES)[number];
export const UNITS = ["day", "week", "month"] as const;
export type UsageUnit = (typeof UNITS)[number];

/** The history's default: the last 30 days, by day. 90 days groups by week and all time by month. */
export const DEFAULT_RANGE: UsageRange = "30d";
export const DEFAULT_UNIT: Record<UsageRange, UsageUnit> = { "7d": "day", "30d": "day", "90d": "week", all: "month" };

/** One agent step's usage as `GET /api/usage` serves it; `agent` is null where the run didn't record it. */
export type HistoryAgent = { agent?: string | null; model: string | null; ms: number; inputTokens: number; outputTokens: number; cost?: Cost | null; turns?: number; counted?: number };
/** `endedAt` null or missing is a run still going: its steps' costs may not be in yet, so none of them counts it as unpriced. */
export type HistoryRun = { runId: string; startedAt: string | null; endedAt?: string | null; agents: HistoryAgent[] };

/**
 * A sum over runs. `costs` holds one sum per currency (never added across them); `unpriced` counts runs that had an
 * agent step with no reported cost, and `untokened` runs that had a step whose turns reported no tokens.
 */
export type UsageTotals = { runs: number; ms: number; inputTokens: number; outputTokens: number; costs: Cost[]; unpriced: number; untokened: number };
export type SplitTotals = UsageTotals & { byAgent: Record<string, UsageTotals>; byModel: Record<string, UsageTotals> };
/** One day, week (from Monday) or month, from `start` up to `end`, in the server's local time. The first one can start before the range does; it counts only the range's runs. */
export type UsageBucket = SplitTotals & { key: string; start: string; end: string; runIds: string[] };
export type UsageHistory = SplitTotals & { range: UsageRange; unit: UsageUnit; from: string; to: string; buckets: UsageBucket[] };

/** The label an agent step without a recorded agent or model is grouped under. */
export const UNKNOWN = "unknown";

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The local start of the day, week (Monday) or month that `at` falls in. */
export function unitStart(at: Date, unit: UsageUnit): Date {
  const d = new Date(at.getFullYear(), at.getMonth(), unit === "month" ? 1 : at.getDate());
  if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

const next = (d: Date, unit: UsageUnit) => (unit === "month" ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + (unit === "week" ? 7 : 1)));
/** A bucket's key: `2026-12-14` for a day or the week starting that Monday, `2026-12` for a month. */
export const bucketKey = (start: Date, unit: UsageUnit) => (unit === "month" ? dayKey(start).slice(0, 7) : dayKey(start));

const zero = (): UsageTotals => ({ runs: 0, ms: 0, inputTokens: 0, outputTokens: 0, costs: [], unpriced: 0, untokened: 0 });
const split = (): SplitTotals => ({ ...zero(), byAgent: {}, byModel: {} });

/** Adds one run's agent steps to `t`: the run counts once, and as unpriced when it ended and one of the steps reported no cost. */
function add(t: UsageTotals, agents: HistoryAgent[], ended: boolean) {
  t.runs++;
  for (const a of agents) {
    t.ms += a.ms;
    t.inputTokens += a.inputTokens;
    t.outputTokens += a.outputTokens;
    if (!a.cost) continue;
    const same = t.costs.find((c) => c.currency === a.cost!.currency);
    if (same) same.amount += a.cost.amount;
    else t.costs.push({ ...a.cost });
  }
  if (ended && agents.some((a) => !a.cost)) t.unpriced++;
  if (agents.some((a) => (a.turns ?? 0) > 0 && !a.counted)) t.untokened++;
}

/** Whether a run has ended; one with no `endedAt` at all counts as still going. */
const hasEnded = (run: Pick<HistoryRun, "endedAt">) => run.endedAt != null;

/** The sum of `runs`, by the same rules as the history's: what the Usage page's flow and run tables show. */
export function totalsOf(runs: Pick<HistoryRun, "endedAt" | "agents">[]): UsageTotals {
  const t = zero();
  for (const run of runs) add(t, run.agents, hasEnded(run));
  return t;
}

function addSplit(t: SplitTotals, run: HistoryRun) {
  const ended = hasEnded(run);
  add(t, run.agents, ended);
  for (const [by, keyOf] of [
    [t.byAgent, (a: HistoryAgent) => a.agent || UNKNOWN],
    [t.byModel, (a: HistoryAgent) => a.model || UNKNOWN],
  ] as const)
    for (const [key, agents] of Map.groupBy(run.agents, keyOf)) add((by[key] ??= zero()), agents, ended);
}

/** Where `range` starts: the start of the day `days - 1` days ago; for all time, the start of the first run's `unit` (or now's when there is none). */
export function rangeStart(range: UsageRange, unit: UsageUnit, now: Date, runs: HistoryRun[]): Date {
  if (range === "all") return unitStart(new Date(runs.reduce((min, r) => Math.min(min, startOf(r)), now.getTime())), unit);
  const days = Number(range.slice(0, -1));
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
}

/** When the run started, in ms; NaN when it has no readable start, and such a run is left out of the history. */
const startOf = (r: Pick<HistoryRun, "startedAt">) => Date.parse(r.startedAt ?? "");

/**
 * The bucket key of a run that started at `startedAt`, or null when it's outside the range or has no start. A run
 * counts whole in the bucket it started in, even when it ran on past the bucket's end.
 */
export const bucketOf = (h: Pick<UsageHistory, "unit" | "from" | "to">, startedAt: string | null) => {
  const at = startOf({ startedAt });
  return at >= Date.parse(h.from) && at < Date.parse(h.to) ? bucketKey(unitStart(new Date(at), h.unit), h.unit) : null;
};

/**
 * The history of `runs` over `range`, in buckets of `unit` (the range's default when left out). Every bucket from the
 * range's start to now is there, empty ones included, so a chart of it has no gaps. Runs outside the range, runs with
 * no readable start and runs with no agent steps (nothing to count) are left out.
 */
export function usageHistory(runs: HistoryRun[], o: { range?: UsageRange; unit?: UsageUnit; now?: Date } = {}): UsageHistory {
  const range = o.range ?? DEFAULT_RANGE;
  const unit = o.unit ?? DEFAULT_UNIT[range];
  const now = o.now ?? new Date();
  const counted = runs.filter((r) => r.agents.length && !Number.isNaN(startOf(r)));
  const from = rangeStart(range, unit, now, counted);
  const end = next(unitStart(now, unit), unit);
  const buckets: UsageBucket[] = [];
  for (let d = unitStart(from, unit); d < end; d = next(d, unit)) buckets.push({ key: bucketKey(d, unit), start: d.toISOString(), end: next(d, unit).toISOString(), runIds: [], ...split() });
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  const h: UsageHistory = { range, unit, from: from.toISOString(), to: end.toISOString(), buckets, ...split() };
  for (const run of counted.sort((a, b) => startOf(a) - startOf(b))) {
    const bucket = byKey.get(bucketOf(h, run.startedAt) ?? "");
    if (!bucket) continue;
    bucket.runIds.push(run.runId);
    addSplit(bucket, run);
    addSplit(h, run);
  }
  return h;
}

/** The shape `usage --json` prints. Scripts read it, so a change to the shape that breaks them raises this. */
export const USAGE_JSON_VERSION = 1;

/**
 * What `agentflows usage --json` prints: its `version`, then the history as `GET /api/usage` serves it, with the data
 * folder it counts, whether T3's runs are in, and the project it was cut to (null for every project). Buckets keep
 * their run ids.
 */
export function usageJson(o: { dataFolder: string; t3: boolean; project: string | null; history: UsageHistory }) {
  const { buckets, byAgent, byModel, range, unit, from, to, ...totals } = o.history;
  return { version: USAGE_JSON_VERSION, dataFolder: o.dataFolder, t3: o.t3, project: o.project, range, unit, from, to, totals, byAgent, byModel, buckets };
}

/** Whether a history query names a known range and unit; for an unknown one, the error to send back. */
export function parseHistoryQuery(q: URLSearchParams): { range: UsageRange; unit: UsageUnit } | { error: string } {
  const range = (q.get("range") ?? DEFAULT_RANGE) as UsageRange;
  if (!RANGES.includes(range)) return { error: `Unknown range "${range}": use ${RANGES.join(", ")}.` };
  const unit = (q.get("by") ?? DEFAULT_UNIT[range]) as UsageUnit;
  if (!UNITS.includes(unit)) return { error: `Unknown grouping "${unit}": use ${UNITS.join(", ")}.` };
  return { range, unit };
}

/** Whether a run belongs to `project`. Runs started before T3's inputs were read have no project; their titles end with its folder name. */
export const inProject = (r: { project: string | null; subject: string }, project: string) =>
  r.project ? r.project === project : r.subject.includes(project) || r.subject.endsWith(` · ${project.split("/").pop()}`);
