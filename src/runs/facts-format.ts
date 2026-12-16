// The facts' JSON and number formats (#437, #438), shared by `agentflows facts`, serve's facts route and the run
// page's scorecard, so all three say the same thing the same way. No Node built-ins: the web app imports it.
import type { Ending, FailedAttempt, PermissionFact, RunFacts, StepFacts, Tokens } from "./run-facts.ts";

// What --json prints, field by field, so a field added to the facts doesn't reach the JSON by accident. The guide
// documents each one (docs/guide/reference.md, "agentflows facts --json"). `version` goes up only when the shape
// changes in a way that breaks a reader: a field renamed, removed or with a new meaning. A new field doesn't bump it.
const tokensJson = (t: Tokens | null) => t && { input: t.input, output: t.output, total: t.total, cost: t.cost && { amount: t.cost.amount, currency: t.cost.currency } };
const failedJson = (a: FailedAttempt) => ({ step: a.step, attempt: a.attempt, error: a.error });
const permissionJson = (p: PermissionFact) => ({ step: p.step, tool: p.tool, allowed: p.allowed, by: p.by, waitedMs: p.waitedMs });
const modelJson = (m: RunFacts["models"][number]) => ({
  step: m.step,
  agent: m.agent,
  requested: m.requested,
  reported: m.reported,
  substitution: m.substitution && { from: m.substitution.from, to: m.substitution.to },
  options: m.options.map((o) => ({ id: o.id, value: o.value })),
  dropped: m.dropped.map((o) => ({ id: o.id, value: o.value, why: o.why })),
});
function endingJson(e: Ending) {
  switch (e.kind) {
    case "end":
      return { kind: e.kind, node: e.node };
    case "failed":
      return { kind: e.kind, status: e.status, step: e.step, error: e.error };
    case "cancelled":
      return { kind: e.kind, step: e.step, reason: e.reason };
    case "open":
      return { kind: e.kind, status: e.status };
  }
}
const stepJson = (s: StepFacts) => ({
  step: s.step,
  node: s.node,
  visit: s.visit,
  kind: s.kind,
  status: s.status,
  exit: s.exit,
  reason: s.reason,
  rejected: s.rejected,
  attempts: s.attempts,
  failedAttempts: s.failedAttempts.map(failedJson),
  corrections: s.corrections,
  permissions: s.permissions.map(permissionJson),
  workMs: s.workMs,
  queuedMs: s.queuedMs,
  personMs: s.personMs,
  tokens: tokensJson(s.tokens),
  models: s.models.map(modelJson),
  childRun: s.childRun,
});
/** One run's facts as `facts --json` prints them, and as GET /api/runs/<id>/facts serves them. */
export const runJson = (f: RunFacts) => ({
  runId: f.runId,
  workflow: f.workflow,
  status: f.status,
  ending: endingJson(f.ending),
  startedAt: f.startedAt,
  endedAt: f.endedAt,
  durationMs: f.durationMs,
  time: { agentMs: f.time.agentMs, queuedMs: f.time.queuedMs, personMs: f.time.personMs },
  tokens: tokensJson(f.tokens),
  visits: f.visits.map((v) => ({ node: v.node, count: v.count, steps: [...v.steps] })),
  failedAttempts: f.failedAttempts.map(failedJson),
  corrections: f.corrections.map((c) => ({ step: c.step, count: c.count })),
  rejects: f.rejects.map((x) => ({ step: x.step, choice: x.choice, reason: x.reason })),
  permissions: f.permissions.map(permissionJson),
  models: f.models.map(modelJson),
  steps: f.steps.map(stepJson),
});

export type RunFactsJson = ReturnType<typeof runJson>;

/** 1500 -> "1.5 s", 95000 -> "1 min 35 s", 4000000 -> "1 h 6 min". The unit is picked after rounding, so 59,960 is "1 min". */
export function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 60) return `${tenths} s`;
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min${s % 60 ? ` ${s % 60} s` : ""}`;
}

/** 1234 -> "1.2k", 950,000 -> "950k", 999,960 -> "1M". The unit is picked after rounding, as in duration. */
export function tokens(n: number) {
  if (n < 1000) return String(n);
  const k = Math.round(n / 100) / 10;
  return k < 1000 ? `${k}k` : `${Math.round(n / 100_000) / 10}M`;
}

const UNDER_ONE = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2, roundingMode: "trunc", useGrouping: false });

/**
 * 0.004 -> "0.004", 0.999 -> "0.99", 1.5 -> "1.50", 1234.4 -> "1234": two significant digits under 1, cut rather than
 * rounded, so a cost under a dollar never reads as a whole one (and 1e-7 isn't written in exponent form); cents up to
 * 100, whole above.
 */
export function money(amount: number) {
  if (amount >= 100) return amount.toFixed(0);
  if (amount >= 1) return amount.toFixed(2);
  return amount ? UNDER_ONE.format(amount) : "0";
}
