// The Usage page's history (#430) as the page shows it: bucket labels, cost text, the chart's series and the hint for
// a cost no agent reported. The sums come from the server (src/runs/usage-history.ts).
import type { Cost } from "../../src/runs/run-usage.ts";
import type { SplitTotals, UsageBucket, UsageRange, UsageTotals, UsageUnit } from "../../src/runs/usage-history.ts";
import { costLabel } from "./transcript.ts";

export const RANGE_LABEL: Record<UsageRange, string> = { "7d": "7 days", "30d": "30 days", "90d": "90 days", all: "All time" };
export const UNIT_LABEL: Record<UsageUnit, string> = { day: "Day", week: "Week", month: "Month" };

/**
 * "Mon 14 Dec", "Week of 14 Dec", "Dec 2026": a bucket as the chart's axis and the filter line name it. Read from its
 * key, the server's local date, so a browser in another time zone names the same day.
 */
export function bucketLabel(b: Pick<UsageBucket, "key">, unit: UsageUnit, long = false): string {
  const [y, m, day0] = b.key.split("-").map(Number);
  const d = new Date(y, m - 1, day0 || 1);
  if (unit === "month") return d.toLocaleDateString(undefined, { month: long ? "long" : "short", year: "numeric" });
  const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(long && unit === "day" ? { weekday: "short", year: "numeric" } : {}) });
  return unit === "week" ? `${long ? "Week of " : ""}${day}` : day;
}

/**
 * Where each agent reports its own usage, from its current docs: Claude Code's `/usage` (`/cost` is an alias,
 * code.claude.com/docs/en/commands), Copilot CLI's `/usage` (github/copilot-cli), and Codex's `/status` for the
 * session's tokens (codex-rs/tui/src/slash_command.rs) and `/usage` for a ChatGPT sign-in's account usage
 * (codex-rs/tui/assets/tooltips.txt).
 */
export const USAGE_COMMANDS: { agent: string; tool: string; command: string }[] = [
  { agent: "claude", tool: "Claude Code", command: "/usage" },
  { agent: "copilot", tool: "Copilot CLI", command: "/usage" },
  { agent: "codex", tool: "Codex", command: "/status (the session's tokens) or /usage (signed in with ChatGPT)" },
];

/** The hint next to an unknown cost: Flows doesn't estimate one, so check in the agent itself; only `agents`' commands when given and known. */
export function unpricedHint(agents?: string[]): string {
  const known = USAGE_COMMANDS.filter((c) => !agents || agents.includes(c.agent));
  const where = (known.length ? known : USAGE_COMMANDS).map((c) => `${c.command} in ${c.tool}`).join(", ");
  return `No price: the agent reported none, and Flows doesn't estimate one. Check usage in the agent itself: ${where}.`;
}

const runsWord = (n: number) => `${n} run${n === 1 ? "" : "s"}`;

/** "$4.20", "$4.20 + 3 runs with no price", "unknown": a total's cost, never estimated; blank with no runs. */
export function totalCost(t: Pick<UsageTotals, "costs" | "unpriced" | "runs">): string {
  if (!t.runs) return "";
  const reported = t.costs.map((c) => costLabel(c)).join(" + ");
  if (!reported) return t.unpriced ? "unknown" : "";
  return t.unpriced ? `${reported} + ${runsWord(t.unpriced)} with no price` : reported;
}

export type Metric = "tokens" | "cost" | "runs";
/** "1.2M / 30k", or "not reported" when some runs' turns reported no tokens and none reported any. */
export const tokensText = (t: Pick<UsageTotals, "inputTokens" | "outputTokens" | "untokened">, fmt: (n: number) => string) =>
  !t.inputTokens && !t.outputTokens && t.untokened ? "not reported" : `${fmt(t.inputTokens)} / ${fmt(t.outputTokens)}`;

export const METRIC_LABEL: Record<Metric, string> = { tokens: "Tokens", cost: "Cost", runs: "Runs" };

/** The currency the cost chart draws: the one with the most reported cost over the range, USD when none. */
export const chartCurrency = (t: Pick<UsageTotals, "costs">) => [...t.costs].sort((a, b) => b.amount - a.amount)[0]?.currency ?? "USD";

/** A total's value on the chart: tokens in and out, the reported cost in `currency`, or runs. */
export function metricValue(t: UsageTotals, metric: Metric, currency: string): number {
  if (metric === "tokens") return t.inputTokens + t.outputTokens;
  if (metric === "cost") return t.costs.find((c: Cost) => c.currency === currency)?.amount ?? 0;
  return t.runs;
}

export type Split = "agent" | "model";
/** The chart colours this many series (--series-1 to 5 in styles.css); the rest fold into "Other". */
export const COLOURS = 5;
export const OTHER = "Other";
/** Agents keep these colour slots, so an agent is the same colour on every range. */
const AGENT_ORDER = ["claude", "copilot", "codex"];

/**
 * The chart's series over the whole range, in colour-slot order: for agents the known ones first, then the rest by
 * tokens; for models, by tokens. Past `COLOURS` the smallest fold into "Other". The order comes from the range,
 * not the bucket, so picking a bucket never repaints the bars.
 */
export function seriesOf(range: SplitTotals, split: Split): string[] {
  const by = split === "agent" ? range.byAgent : range.byModel;
  const size = (k: string) => by[k].inputTokens + by[k].outputTokens;
  const keys = Object.keys(by).sort((a, b) => size(b) - size(a) || a.localeCompare(b));
  if (split === "agent") keys.sort((a, b) => rank(a) - rank(b));
  return keys.length > COLOURS ? [...keys.slice(0, COLOURS), OTHER] : keys;
}
const rank = (agent: string) => {
  const i = AGENT_ORDER.indexOf(agent);
  return i < 0 ? AGENT_ORDER.length : i;
};

/** The series the runs chart draws: one, as a run with two agents or models still counts once. */
export const RUNS_SERIES = "Runs";

/** A bucket's value per series; whatever isn't one of `series` goes to "Other". Runs aren't split: see RUNS_SERIES. */
export function stackOf(b: SplitTotals, split: Split, series: string[], metric: Metric, currency: string): { key: string; value: number }[] {
  if (metric === "runs") return [{ key: RUNS_SERIES, value: b.runs }];
  const by = split === "agent" ? b.byAgent : b.byModel;
  const out = new Map(series.map((k) => [k, 0]));
  for (const [k, t] of Object.entries(by)) {
    const key = out.has(k) ? k : OTHER;
    out.set(key, (out.get(key) ?? 0) + metricValue(t, metric, currency));
  }
  return [...out].map(([key, value]) => ({ key, value }));
}

/** A round axis top at or above `max`: 1, 2 or 5 times a power of ten. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].map((m) => m * p).find((v) => v >= max) ?? 10 * p);
}
