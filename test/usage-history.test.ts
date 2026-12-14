import assert from "node:assert/strict";
import test from "node:test";
import { bucketOf, inProject, parseHistoryQuery, totalsOf, unitStart, usageHistory, type HistoryRun } from "../src/runs/usage-history.ts";

// Local times, so the buckets are the same in every time zone the tests run in. Monday 14 Dec 2026, noon.
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).toISOString();
const now = new Date(2026, 11, 14, 12);
const claude = (inputTokens: number, amount?: number, model = "opus") => ({ agent: "claude", model, ms: 60_000, inputTokens, outputTokens: 10, cost: amount === undefined ? null : { amount, currency: "USD" } });
const codex = (inputTokens: number) => ({ agent: "codex", model: "gpt", ms: 30_000, inputTokens, outputTokens: 5, cost: null });
// Ended runs, an hour after they started: a run with no end is still going (see the test on it).
const run = (runId: string, startedAt: string | null, agents: HistoryRun["agents"]): HistoryRun => ({ runId, startedAt, endedAt: startedAt && (Number.isNaN(Date.parse(startedAt)) ? startedAt : new Date(Date.parse(startedAt) + 3_600_000).toISOString()), agents });

test("the default history is the last 30 days by day, every day there even with no runs", () => {
  const h = usageHistory([], { now });
  assert.deepEqual([h.range, h.unit, h.buckets.length], ["30d", "day", 30]);
  assert.deepEqual([h.buckets[0].key, h.buckets.at(-1)!.key], ["2026-11-15", "2026-12-14"]);
  assert.deepEqual([h.runs, h.inputTokens, h.costs, h.unpriced], [0, 0, [], 0]);
});

test("90 days groups by week from Monday, all time by month from the first run's month", () => {
  const ninety = usageHistory([], { range: "90d", now });
  assert.equal(ninety.unit, "week");
  for (const b of ninety.buckets) assert.equal(new Date(b.start).getDay(), 1, `${b.key} starts on a Monday`);
  assert.equal(ninety.buckets.at(-1)!.key, "2026-12-14");
  const all = usageHistory([run("old", at(9, 3), [claude(1)])], { range: "all", now });
  assert.deepEqual(all.buckets.map((b) => b.key), ["2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(usageHistory([], { range: "7d", unit: "month", now }).buckets.map((b) => b.key), ["2026-12"]);
});

test("a range grouped by a longer unit still counts only the range's own days, in a partial first bucket", () => {
  const runs = [run("in", at(12, 8), [claude(1)]), run("before", at(12, 2), [claude(1)])];
  const month = usageHistory(runs, { range: "7d", unit: "month", now });
  assert.deepEqual([month.buckets[0].key, month.buckets[0].runIds, month.runs], ["2026-12", ["in"], 1]);
  assert.equal(month.from, new Date(2026, 11, 8).toISOString(), "the range starts 6 days before today, not at the month's start");
  assert.equal(bucketOf(month, at(12, 2)), null);
  const weeks = usageHistory([run("day31", at(11, 14), [claude(1)]), run("day30", at(11, 15), [claude(1)])], { range: "30d", unit: "week", now });
  assert.deepEqual(weeks.buckets.flatMap((b) => b.runIds), ["day30"]);
});

test("runs with no readable start or no agent steps are left out, and never break the history", () => {
  const h = usageHistory([run("nostart", null, [claude(1)]), run("bad", "not a date", [claude(1)]), run("noagents", at(12, 14), []), run("ok", at(12, 14), [claude(5)])], { range: "all", now });
  assert.deepEqual([h.buckets.map((b) => b.key), h.runs, h.inputTokens], [["2026-12"], 1, 5]);
  assert.equal(bucketOf(h, null), null);
});

test("a run still going isn't counted as unpriced: its steps' costs may not be in yet", () => {
  const h = usageHistory([{ ...run("going", at(12, 14), [claude(5)]), endedAt: null }, { ...run("done", at(12, 14), [codex(5)]), endedAt: at(12, 14, 13) }], { range: "7d", now });
  assert.deepEqual([h.runs, h.unpriced, h.byAgent.claude.unpriced, h.byAgent.codex.unpriced], [2, 1, 0, 1]);
  // A run with no endedAt at all is still going too.
  const { endedAt: _, ...noEnd } = run("noend", at(12, 14), [codex(5)]);
  assert.deepEqual([usageHistory([noEnd], { range: "7d", now }).unpriced, totalsOf([noEnd]).unpriced], [0, 0]);
});

test("the flow and run tables' totals follow the history's rules: per currency, ended runs with no price counted", () => {
  const runs = [run("a", at(12, 14), [claude(10, 0.5), codex(1)]), run("b", at(12, 13), [claude(5, 0.25)]), { ...run("c", at(12, 14), [codex(2)]), endedAt: null }];
  assert.deepEqual(totalsOf(runs), { runs: 3, ms: 180_000, inputTokens: 18, outputTokens: 30, costs: [{ amount: 0.75, currency: "USD" }], unpriced: 1, untokened: 0 });
  const h = usageHistory(runs, { range: "7d", now });
  assert.deepEqual(totalsOf(runs), { runs: h.runs, ms: h.ms, inputTokens: h.inputTokens, outputTokens: h.outputTokens, costs: h.costs, unpriced: h.unpriced, untokened: h.untokened });
});

test("a run that crosses a bucket's end counts whole in the bucket it started in", () => {
  // Started Sunday 23:30, ended Monday 01:30: a day, week and month edge apart.
  const late = { ...run("late", new Date(2026, 10, 29, 23, 30).toISOString(), [claude(100, 1)]), endedAt: new Date(2026, 10, 30, 1, 30).toISOString() };
  const lateMonth = { ...run("month", new Date(2026, 10, 30, 23, 30).toISOString(), [claude(50)]), endedAt: new Date(2026, 11, 1, 1).toISOString() };
  const byDay = usageHistory([late, lateMonth], { range: "30d", now });
  assert.deepEqual(byDay.buckets.filter((b) => b.runs).map((b) => [b.key, b.runIds, b.inputTokens, b.ms]), [
    ["2026-11-29", ["late"], 100, 60_000],
    ["2026-11-30", ["month"], 50, 60_000],
  ]);
  const byWeek = usageHistory([late], { range: "30d", unit: "week", now });
  assert.deepEqual(byWeek.buckets.filter((b) => b.runs).map((b) => b.key), ["2026-11-23"]);
  const byMonth = usageHistory([lateMonth], { range: "all", now });
  assert.deepEqual(byMonth.buckets.map((b) => [b.key, b.runs]), [["2026-11", 1], ["2026-12", 0]]);
});

test("across a daylight saving change, every local day is one bucket and a run lands on its local day", () => {
  const tz = process.env.TZ;
  try {
    // Spring and fall changes in both hemispheres, and Lord Howe's half-hour one.
    for (const zone of ["Europe/Warsaw", "America/New_York", "Australia/Lord_Howe", "America/Sao_Paulo"]) {
      process.env.TZ = zone;
      for (const [y, m] of [[2026, 2], [2026, 9]]) {
        for (const now of [new Date(y, m + 1, 5, 0, 5), new Date(y, m + 1, 5, 23, 55)]) {
          const runs = Array.from({ length: 40 }, (_, i) => run(`r${i}`, new Date(y, m, 1 + i, i % 2 ? 0 : 23, i % 2 ? 5 : 55).toISOString(), [claude(1)]));
          for (const [range, unit] of [["30d", "day"], ["90d", "week"], ["all", "month"]] as const) {
            const h = usageHistory(runs, { range, unit, now });
            const keys = h.buckets.map((b) => b.key);
            assert.equal(new Set(keys).size, keys.length, `${zone} ${range}: no bucket twice`);
            for (const [i, b] of h.buckets.entries()) if (i) assert.equal(b.start, h.buckets[i - 1].end, `${zone} ${range}: no gap before ${b.key}`);
            for (const b of h.buckets) for (const id of b.runIds) assert.equal(bucketOf(h, runs.find((r) => r.runId === id)!.startedAt), b.key);
          }
          const days = usageHistory(runs, { range: "30d", now });
          for (const r of runs) {
            const local = new Date(r.startedAt!);
            const key = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(local.getDate()).padStart(2, "0")}`;
            const b = days.buckets.find((b) => b.runIds.includes(r.runId));
            if (b) assert.equal(b.key, key, `${zone}: ${r.runId} on its local day`);
          }
        }
      }
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test("a run whose turns reported no tokens is counted as such, so its zero isn't read as no use", () => {
  const silent = { agent: "copilot", model: "auto", ms: 1, inputTokens: 0, outputTokens: 0, cost: null, turns: 3, counted: 0 };
  const h = usageHistory([run("a", at(12, 14), [silent]), run("b", at(12, 14), [{ ...claude(9), turns: 2, counted: 2 }])], { range: "7d", now });
  assert.deepEqual([h.untokened, h.byAgent.copilot.untokened, h.byAgent.claude.untokened], [1, 1, 0]);
});

test("a bucket sums its runs by agent and by model, and leaves out runs outside the range", () => {
  const h = usageHistory(
    [
      run("a", at(12, 14, 9), [claude(100, 0.5), codex(40)]),
      run("b", at(12, 14, 18), [claude(200, 1.25, "sonnet")]),
      run("c", at(12, 10), [codex(7)]),
      run("old", at(10, 1), [claude(999, 9)]),
    ],
    { range: "7d", now },
  );
  assert.deepEqual(h.buckets.map((b) => b.key), ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
  const today = h.buckets.at(-1)!;
  assert.deepEqual(today.runIds, ["a", "b"]);
  assert.deepEqual([today.runs, today.inputTokens, today.outputTokens, today.ms], [2, 340, 25, 150_000]);
  assert.deepEqual(today.costs, [{ amount: 1.75, currency: "USD" }]);
  assert.equal(today.unpriced, 1, "run a had a codex step with no price");
  assert.deepEqual(Object.keys(today.byAgent).sort(), ["claude", "codex"]);
  assert.deepEqual([today.byAgent.claude.runs, today.byAgent.claude.inputTokens, today.byAgent.claude.unpriced], [2, 300, 0]);
  assert.deepEqual([today.byAgent.codex.runs, today.byAgent.codex.unpriced, today.byAgent.codex.costs], [1, 1, []]);
  assert.deepEqual(Object.keys(today.byModel).sort(), ["gpt", "opus", "sonnet"]);
  assert.deepEqual([h.runs, h.inputTokens, h.unpriced], [3, 347, 2]);
  assert.equal(h.byAgent.codex.runs, 2);
  assert.equal(bucketOf(h, at(12, 10)), "2026-12-10");
  assert.equal(bucketOf(h, at(10, 1)), null);
});

test("a step with no agent or model is grouped as unknown, and costs in two currencies stay apart", () => {
  const h = usageHistory([run("a", at(12, 14), [{ model: null, ms: 0, inputTokens: 1, outputTokens: 1, cost: { amount: 2, currency: "EUR" } }, claude(1, 1)])], { range: "7d", now });
  assert.deepEqual(Object.keys(h.byAgent).sort(), ["claude", "unknown"]);
  assert.ok(h.byModel.unknown);
  assert.deepEqual(h.costs, [{ amount: 2, currency: "EUR" }, { amount: 1, currency: "USD" }]);
  assert.equal(h.unpriced, 0);
});

test("unitStart finds the day, the Monday and the first of the month", () => {
  const sunday = new Date(2026, 11, 13, 23);
  assert.equal(unitStart(sunday, "day").getTime(), new Date(2026, 11, 13).getTime());
  assert.equal(unitStart(sunday, "week").getTime(), new Date(2026, 11, 7).getTime());
  assert.equal(unitStart(sunday, "month").getTime(), new Date(2026, 11, 1).getTime());
});

test("the history query takes a known range and grouping, the range's default grouping, and refuses others", () => {
  assert.deepEqual(parseHistoryQuery(new URLSearchParams()), { range: "30d", unit: "day" });
  assert.deepEqual(parseHistoryQuery(new URLSearchParams("range=90d")), { range: "90d", unit: "week" });
  assert.deepEqual(parseHistoryQuery(new URLSearchParams("range=all&by=day")), { range: "all", unit: "day" });
  assert.match((parseHistoryQuery(new URLSearchParams("range=1y")) as { error: string }).error, /Unknown range "1y": use 7d, 30d, 90d, all/);
  assert.match((parseHistoryQuery(new URLSearchParams("by=hour")) as { error: string }).error, /Unknown grouping "hour"/);
});

test("a run is in a project by its project, or by its title when it has none", () => {
  assert.equal(inProject({ project: "/p/app", subject: "" }, "/p/app"), true);
  assert.equal(inProject({ project: "/p/other", subject: "" }, "/p/app"), false);
  assert.equal(inProject({ project: null, subject: "Fix · app" }, "/p/app"), true);
});
