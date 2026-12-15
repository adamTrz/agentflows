// `agentflows facts <run> [--json]` (#437): a runner run's facts, its subflow runs' included, read from the data
// folder's run folders. Reads only; no server needed.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readRun } from "./runner/host.ts";
import { readRunFacts, type Ending, type RunFacts } from "./runs/run-facts.ts";

/** The run's facts and those of every subflow run it started, depth first in the order their steps started. */
export type FactsReport = { run: RunFacts; subflows: RunFacts[] };

/** Reads run `runId` and its subflow runs from `runsDir`; throws when there is no runner run folder by that id. */
export function readFacts(runsDir: string, runId: string): FactsReport {
  // A run id names a folder in runsDir: never let it climb out.
  if (!runId || /[/\\]|^\.\.?$/.test(runId)) throw new Error(`"${runId}" is not a run id.`);
  const dir = join(runsDir, runId);
  const run = existsSync(dir) ? readRunFacts(dir) : undefined;
  if (!run) throw new Error(`No runner run ${runId} in ${runsDir}. Facts read a Flows runner run's folder; a T3 run keeps its record in T3. Pass the --root serve uses if the run is in another data folder.`);
  const subflows: RunFacts[] = [];
  // A subflow run's folder is `<parentRunId>.<step>`, and its record names its parent, as sim save reads them.
  const walk = (f: RunFacts) => {
    const children = readdirSync(runsDir)
      .filter((name) => name.startsWith(`${f.runId}.`) && readRun(join(runsDir, name))?.run.parentRunId === f.runId)
      .flatMap((name) => readRunFacts(join(runsDir, name)) ?? [])
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const child of children) (subflows.push(child), walk(child));
  };
  walk(run);
  return { run, subflows };
}

/** What --json prints. `version` goes up only when the shape changes in a way that breaks a reader. */
export const factsJson = (r: FactsReport) => ({ version: 1, ...r });

/** 1500 -> "1.5 s", 95000 -> "1 min 35 s", 4000000 -> "1 h 6 min". */
export function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min${s % 60 ? ` ${s % 60} s` : ""}`;
}

const tokens = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));

function endingLine(e: Ending) {
  switch (e.kind) {
    case "end":
      return `ended at ${e.node}`;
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
  if (f.tokens) out.push(`tokens: ${tokens(f.tokens.input)} in, ${tokens(f.tokens.output)} out${f.tokens.cost ? `, ${f.tokens.cost.amount.toFixed(2)} ${f.tokens.cost.currency}` : ", cost not reported by every step"}`);
  const loops = f.visits.filter((v) => v.count > 1);
  if (loops.length) out.push(`loops: ${loops.map((v) => `${v.node} ran ${v.count} times`).join(", ")}`);
  for (const a of f.failedAttempts) out.push(`failed attempt: ${a.step}${a.error ? `: ${a.error}` : ""}`);
  for (const c of f.corrections) out.push(`correction prompts: ${c.step}, ${c.count}`);
  for (const r of f.rejects) out.push(`rejected: ${r.step} answered ${r.choice}${r.reason ? `: ${r.reason}` : ""}`);
  const asked = f.permissions.filter((p) => p.waitedMs !== null);
  if (f.permissions.length) out.push(`permission questions: ${f.permissions.length}${asked.length ? `, ${asked.length} to a person` : ""}`);
  for (const m of f.models) out.push(`model: ${m.step} on ${m.agent}, asked ${m.requested ?? "the default"}, reported ${m.reported}${m.substitution ? ` (substituted ${m.substitution.from} -> ${m.substitution.to})` : ""}`);
  return out.join("\n  ");
}

/** The plain form: the run, then each subflow run. */
export const renderFacts = (r: FactsReport) => [runSummary(r.run), ...r.subflows.map((f) => `subflow ${runSummary(f)}`)].join("\n");
