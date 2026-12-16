// `agentflows facts <run> [--json]` (#437): a runner run's facts, its subflow runs included, read from the data
// folder's run folders. Reads only; no server needed.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readRun } from "./runner/host.ts";
import { readRunFacts, type Ending, type FailedAttempt, type PermissionFact, type RunFacts, type StepFacts, type Tokens } from "./runs/run-facts.ts";

/** The run's facts and those of every subflow run it started, depth first in the order their steps started. */
export type FactsReport = { run: RunFacts; subflows: RunFacts[] };

/** Reads run `runId` and its subflow runs from `runsDir`; throws when there is no runner run folder by that id. */
export function readFacts(runsDir: string, runId: string): FactsReport {
  // A run id names a folder in runsDir: never let it climb out.
  if (!runId || /[/\\]|^\.\.?$/.test(runId)) throw new Error(`"${runId}" is not a run id.`);
  const dir = join(runsDir, runId);
  const run = existsSync(dir) ? readRunFacts(dir) : undefined;
  if (!run) throw new Error(`No runner run ${runId} in ${runsDir}. Facts read a Flows runner run's folder; a T3 run keeps its record in T3. Pass the --root serve uses if the run is in another data folder.`);
  // A subflow run's folder is `<parentRunId>.<step>`, and its record names its parent, as sim save reads them. Each
  // candidate is read once.
  const byParent = new Map<string, string[]>();
  for (const name of readdirSync(runsDir)) {
    if (!name.startsWith(`${runId}.`)) continue;
    const parent = readRun(join(runsDir, name))?.run.parentRunId;
    if (parent) byParent.set(parent, [...(byParent.get(parent) ?? []), name]);
  }
  const subflows: RunFacts[] = [];
  // A hand-edited or broken run.json could name its own descendant as its parent: each run is read once.
  const seen = new Set([runId]);
  const walk = (f: RunFacts) => {
    const names = (byParent.get(f.runId) ?? []).filter((name) => !seen.has(name));
    for (const name of names) seen.add(name);
    const children = names.flatMap((name) => readRunFacts(join(runsDir, name)) ?? []).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const child of children) (subflows.push(child), walk(child));
  };
  walk(run);
  return { run, subflows };
}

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
const runJson = (f: RunFacts) => ({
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

/** What --json prints. */
export const factsJson = (r: FactsReport) => ({ version: 1, run: runJson(r.run), subflows: r.subflows.map(runJson) });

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

/** A fact on one line: an agent's or a person's text may hold newlines or terminal escape codes; long text is cut. */
// Whole terminal escape sequences, then any other control character: a CSI (`ESC [ ... final`, or C1 `\u009b`), an
// OSC (`ESC ] ... BEL` or `ESC \`, as a link or a window title), or any other two-byte `ESC x`.
const ANSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[ -~]?/g;

export function oneLine(text: string, max = 300) {
  const flat = text.replace(ANSI, "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

function endingLine(e: Ending) {
  switch (e.kind) {
    case "end":
      return e.node ? `ended at ${e.node}` : "ended";
    case "failed":
      return `failed${e.step ? ` in ${e.step}` : ""} (${e.status})${e.error ? `: ${e.error}` : ""}`;
    case "cancelled":
      return `cancelled${e.step ? ` in ${e.step}` : ""}${e.reason ? `: ${e.reason}` : ""}`;
    case "open":
      return `still ${e.status}`;
  }
}

/** A short readable summary of one run: only the facts that say something, each with the step it comes from. */
function runSummary(f: RunFacts) {
  const out = [`${f.runId} (${f.workflow}): ${endingLine(f.ending)}`];
  const t = f.time;
  out.push(`time: ${duration(f.durationMs)} in all; agents ${duration(t.agentMs)}, waiting on a person ${duration(t.personMs)}${t.queuedMs ? `, queued ${duration(t.queuedMs)}` : ""}`);
  if (f.tokens) out.push(`tokens: ${tokens(f.tokens.input)} in, ${tokens(f.tokens.output)} out${f.tokens.cost ? `, ${money(f.tokens.cost.amount)} ${f.tokens.cost.currency}` : ", cost not reported by every step"}`);
  const loops = f.visits.filter((v) => v.count > 1);
  if (loops.length) out.push(`loops: ${loops.map((v) => `${v.node} ran ${v.count} times`).join(", ")}`);
  for (const a of f.failedAttempts) out.push(`failed attempt: ${a.step}${a.error ? `: ${a.error}` : ""}`);
  for (const c of f.corrections) out.push(`correction prompts: ${c.step}, ${c.count}`);
  for (const r of f.rejects) out.push(`rejected: ${r.step} answered ${r.choice}${r.reason ? `: ${r.reason}` : ""}`);
  for (const p of f.permissions)
    out.push(`permission: ${p.step}${p.tool ? ` ${p.tool}` : ""}, ${p.allowed === null ? "unanswered" : p.allowed ? "allowed" : "denied"}${p.by ? ` by ${p.by}` : ""}${p.waitedMs !== null ? ` after ${duration(p.waitedMs)}` : ""}`);
  for (const m of f.models) out.push(`model: ${m.step} on ${m.agent}, asked ${m.requested ?? "the default"}, reported ${m.reported}${m.substitution ? ` (substituted ${m.substitution.from} -> ${m.substitution.to})` : ""}`);
  return out.map((l) => oneLine(l)).join("\n  ");
}

/** The plain form: the run, then each subflow run. */
export const renderFacts = (r: FactsReport) => [runSummary(r.run), ...r.subflows.map((f) => `subflow ${runSummary(f)}`)].join("\n");
