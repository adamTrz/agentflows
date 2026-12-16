// The run page's scorecard (#438): a run's facts (src/runs/run-facts.ts, as GET /api/runs/<id>/facts serves them), as
// lines a person reads at the top of the run's pane. Each fact names the step it comes from and links to that step's node.
import { nodeIdOfStep, type Flow } from "../../src/model/flow.ts";
import { isOpenRun, type RunDetail, type RunSource } from "../../src/model/run.ts";
import { duration, money, tokens, type RunFactsJson } from "../../src/runs/facts-format.ts";

/** What the facts route serves: the facts, where the run ran, and whether its journal and transcripts were there to read (never on T3). */
export type ServedFacts = { run: RunFactsJson; source: RunSource; recorded: { journal: boolean; transcripts: boolean } };

/**
 * Which read of the run's facts the scorecard wants now, as a key: null while the run is still moving (the scorecard
 * shows a placeholder and reads nothing). A paused run failed and waits for a resume, so it counts as ended and is read.
 * A resumed run that pauses again keeps its status, so the key also takes when the run last changed; a stopped run
 * doesn't change, so the key stays put and the facts are read once per stop. `tries` asks again after a failed read.
 */
export function factsReadKey(run: Pick<RunDetail["run"], "runId" | "status" | "endedAt" | "updatedAt">, tries = 0): string | null {
  if (isOpenRun(run.status) && run.status !== "paused") return null;
  return `${run.runId}:${run.status}:${run.endedAt ?? run.updatedAt}:${tries}`;
}

/** One fact: its text, and the canvas node it links to (null when the flow has no node by that id). */
export type Fact = { text: string; node: string | null };
export type Row = { label: string; facts: Fact[] };
export type Scorecard = { ending: Fact & { tone: "good" | "bad" | "neutral" | "busy" }; summary: string; notRecorded: string | null; rows: Row[] };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A step as the scorecard names it: its node's name, then what the step name adds (`#2` for a second visit,
 * `/attempt-2` for a retry, `/permission-1` for a question). The node is null when the flow on the page has none by
 * that id, so the fact shows without a link.
 */
export function stepFact(flow: Flow, step: string): { name: string; node: string | null } {
  const id = nodeIdOfStep(step);
  const node = flow.nodes.find((n) => n.id === id);
  const rest = step.slice(id.length);
  return { name: `${node?.name ?? id}${rest.startsWith("#") ? " " : ""}${rest}`, node: node ? id : null };
}

/** The scorecard of a run that has stopped moving: completed, failed (paused or stopped) or cancelled. */
export function scorecard(flow: Flow, served: ServedFacts): Scorecard {
  const f = served.run;
  const onT3 = served.source === "t3";
  const unread = !served.recorded.journal && !served.recorded.transcripts;
  const at = (step: string, text: (name: string) => string): Fact => {
    const s = stepFact(flow, step);
    return { text: text(s.name), node: s.node };
  };
  const e = f.ending;
  const ending: Scorecard["ending"] =
    e.kind === "end"
      ? { ...(e.node ? at(e.node, (n) => `Ended at ${n}`) : { text: "Ended", node: null }), tone: "good" }
      : e.kind === "failed"
        ? { ...(e.step ? at(e.step, (n) => `Failed in ${n} (${e.status})`) : { text: `Failed (${e.status})`, node: null }), tone: "bad" }
        : e.kind === "cancelled"
          ? { ...(e.step ? at(e.step, (n) => `Cancelled in ${n}`) : { text: "Cancelled", node: null }), tone: "neutral" }
          : { text: `Still ${e.status}`, node: null, tone: "busy" };
  ending.text += (e.kind === "failed" && e.error ? `: ${e.error}` : e.kind === "cancelled" && e.reason ? `: ${e.reason}` : "");

  const loops = f.visits.filter((v) => v.count > 1);
  const problems = [
    loops.length && plural(loops.length, "loop"),
    f.failedAttempts.length && plural(f.failedAttempts.length, "failed attempt"),
    f.corrections.length && plural(f.corrections.reduce((n, c) => n + c.count, 0), "correction prompt"),
    f.rejects.length && plural(f.rejects.length, "reject"),
  ].filter(Boolean);
  // On T3 nothing says whether an agent needed a correction prompt, so "none" would claim more than is known.
  const none = unread ? "no loops, failures or rejects" : "no loops, failures, rejects or correction prompts";
  const summary = [`Took ${duration(f.durationMs)}`, problems.length ? problems.join(" · ") : none, f.tokens && `${tokens(f.tokens.total)} tokens`].filter(Boolean).join(" · ");

  const t = f.time;
  const rows: Row[] = [
    {
      label: "Time",
      facts: [{ text: [`agents ${duration(t.agentMs)}`, `waiting on a person ${duration(t.personMs)}`, t.queuedMs ? `queued ${duration(t.queuedMs)}` : ""].filter(Boolean).join(", "), node: null }],
    },
    {
      label: "Tokens",
      facts: f.tokens ? [{ text: `${tokens(f.tokens.input)} in, ${tokens(f.tokens.output)} out, ${f.tokens.cost ? `${money(f.tokens.cost.amount)} ${f.tokens.cost.currency}` : "cost not reported by every step"}`, node: null }] : [],
    },
    { label: "Loops", facts: loops.map((v) => at(v.node, (n) => `${n} ×${v.count}`)) },
    { label: "Failed attempts", facts: f.failedAttempts.map((a) => at(a.step, (n) => `${n}${a.error ? `: ${a.error}` : ""}`)) },
    { label: "Correction prompts", facts: f.corrections.map((c) => at(c.step, (n) => `${n}: ${c.count}`)) },
    { label: "Rejects", facts: f.rejects.map((r) => at(r.step, (n) => `${n}: ${r.choice}${r.reason ? `, “${r.reason}”` : ""}`)) },
    {
      label: "Permission questions",
      facts: f.permissions.map((p) =>
        at(p.step, (n) => `${n}${p.tool ? ` ${p.tool}` : ""}: ${p.allowed === null ? "unanswered" : p.allowed ? "allowed" : "denied"}${p.by ? ` by ${p.by}` : ""}${p.waitedMs !== null ? ` after ${duration(p.waitedMs)}` : ""}`),
      ),
    },
    {
      label: "Models",
      facts: f.models.map((m) =>
        at(m.step, (n) =>
          [
            `${n} on ${m.agent}: asked ${m.requested ?? "the default"}, reported ${m.reported}`,
            m.substitution && ` (substituted ${m.substitution.from} → ${m.substitution.to})`,
            m.dropped.length ? ` · dropped ${m.dropped.map((d) => d.id).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(""),
        ),
      ),
    },
  ].filter((r) => r.facts.length);
  const unknown = "Correction prompts, queue time, tokens, models and permissions answered without a person";
  const notRecorded = onT3 ? `${unknown} are not recorded on T3.` : unread ? `${unknown} are left out: this run's folder couldn't be read.` : null;
  return { ending, summary, notRecorded, rows };
}
