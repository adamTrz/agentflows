// A run's facts (#437): what happened, computed from what a runner run's folder already records (run.json, log.jsonl
// and the step transcripts). Phase 1 of docs/research/run-evaluation.md; the run page's scorecard (#438) and the retro
// (#440) read these. Read only: no format change, nothing written.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { attemptOf, isPermissionStep, nodeIdOfStep, outcomeOf } from "../model/flow.ts";
import { BY_PERSON } from "../model/permission.ts";
import { readRun } from "../runner/host.ts";
import { QUEUED, isOpenRun, type RunDetail, type RunStep, type Usage } from "../model/run.ts";

/**
 * How the run ended: at an End node; failed (paused or stopped on an error, `step` the step that failed); cancelled
 * (`step` the step it was in); or not yet, while the run is open.
 */
export type Ending =
  | { kind: "end"; node: string; message: string | null }
  | { kind: "failed"; status: string; step: string | null; error: string | null }
  | { kind: "cancelled"; step: string | null; reason: string | null }
  | { kind: "open"; status: string };

/** One attempt of a step that failed. `step` is the attempt's own step name (`build`, `build/attempt-2`). */
export type FailedAttempt = { step: string; attempt: number; error: string | null };

/**
 * A permission question an agent asked during a step. `step` is the question's own step when a person answered it
 * (`build/permission-1`), else the attempt it came from; `by` is who answered: the person, the runtime mode, or the
 * runner itself. `waitedMs` is the time a person took, null when no person was asked.
 */
export type PermissionFact = { step: string; title: string | null; allowed: boolean | null; by: string; waitedMs: number | null };

/** The agent and model one attempt of an agent step ran on, as the step records it (runner runs with real agents only). */
export type ModelFact = { step: string; agent: string; requested: string | null; reported: string; substitution: { from: string; to: string } | null };

/** Tokens of a step or a run; `cost` only where every counted step's agent reported one in the same currency. */
export type Tokens = { input: number; output: number; total: number; cost: { amount: number; currency: string } | null };

/**
 * One visit of a node: the step the journal names (`draft`, `draft#2`), with its attempts folded in. `exit` is the
 * agent's exit, the Human step's choice or the command's exit code, from the last attempt. Times are in milliseconds:
 * `workMs` is the step's time with the queue and any wait on a person taken out (the agent's time, on an agent step); `personMs` is the time a person took,
 * on a Human step or on the step's permission questions; `queuedMs` is the wait for an agent slot.
 */
export type StepFacts = {
  step: string;
  node: string;
  visit: number;
  kind: RunStep["kind"];
  status: RunStep["status"];
  exit: string | null;
  /** A Human step's reason, when the person gave one. */
  reason: string | null;
  /** A Human step answered with a choice other than its first. */
  rejected: boolean;
  attempts: number;
  failedAttempts: FailedAttempt[];
  /** Prompts sent after the first in a session, because the agent's turn ended with no result or one that did not fit. */
  corrections: number;
  permissions: PermissionFact[];
  workMs: number;
  queuedMs: number;
  personMs: number;
  tokens: Tokens | null;
  models: ModelFact[];
  /** The run a subflow step started. */
  childRun: string | null;
};

/** A Human answer other than the step's first choice, or a permission a person denied. */
export type Reject = { step: string; choice: string; reason: string | null };

export type RunFacts = {
  runId: string;
  workflow: string;
  status: string;
  ending: Ending;
  startedAt: string;
  endedAt: string | null;
  /** Wall-clock time from start to end (to the last update while open). */
  durationMs: number;
  /** Step time added up over the run's steps (agent steps only, for agentMs): more than durationMs when branches ran side by side. */
  time: { agentMs: number; queuedMs: number; personMs: number };
  tokens: Tokens | null;
  /** How many times each node ran, in the order first reached; a count above 1 is a loop. */
  visits: { node: string; count: number; steps: string[] }[];
  failedAttempts: FailedAttempt[];
  corrections: { step: string; count: number }[];
  rejects: Reject[];
  permissions: PermissionFact[];
  models: ModelFact[];
  steps: StepFacts[];
};

/** A log.jsonl event as far as facts read it. */
export type JournalEvent = { at: string; event: string; step?: string; set?: Record<string, unknown> };

/** Each agent step's transcript (`steps/<step>.jsonl`), keyed by its step name, as JSONL text. */
export type Transcripts = Record<string, string>;

const ms = (from: string, to: string | null | undefined) => (to ? Math.max(0, Date.parse(to) - Date.parse(from)) : 0);

const lines = (text: string | undefined) =>
  (text ?? "").split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try {
      return [JSON.parse(l) as Record<string, unknown>];
    } catch {
      return [];
    }
  });

/** The visit a step name is: `draft#3` -> 3, `draft` -> 1. */
const visitOf = (name: string) => Number(/#(\d+)$/.exec(name.split("/")[0])?.[1] ?? 1);

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The error a journaled failure carries: `Cause([Fail(Error: x)])` -> `x`. */
const errorText = (detail: string | null) => (detail ? (/Error: (.*?)\)\]\)$/s.exec(detail)?.[1] ?? detail) : null);

/** A step a run cancel stopped: it didn't fail on its own. */
const wasCancelled = (s: RunStep) => errorText(s.detail) === "cancelled";

/** Prompts after the first in each session of a transcript: the runner's correction prompts. A resumed session's first prompt is its resume prompt, not a correction. */
function correctionsIn(transcript: Record<string, unknown>[]) {
  let n = 0;
  let inSession = 0;
  for (const u of transcript) {
    if (u.kind === "session") inSession = 0;
    else if (u.kind === "prompt" && inSession++ > 0) n++;
  }
  return n;
}

/** Time from each `step_queued` to the step's next event, per step name: the wait for an agent slot. */
function queuedTimes(journal: JournalEvent[]) {
  const out = new Map<string, number>();
  const since = new Map<string, string>();
  for (const e of journal) {
    if (!e.step) continue;
    if (e.event === "step_queued") since.set(e.step, e.at);
    else if (since.has(e.step) && !(e.event === "step_updated" && e.set?.detail === QUEUED)) {
      out.set(e.step, (out.get(e.step) ?? 0) + ms(since.get(e.step)!, e.at));
      since.delete(e.step);
    }
  }
  return out;
}

function addTokens(into: Tokens | null, u: Usage | undefined): Tokens | null {
  if (!u) return into;
  const t = into ?? { input: 0, output: 0, total: 0, cost: null };
  // Each attempt is its own step with its own usage, so they add up. Mixed currencies or a missing cost leave none.
  const cost = !into ? (u.cost ?? null) : t.cost && u.cost && t.cost.currency === u.cost.currency ? { amount: t.cost.amount + u.cost.amount, currency: t.cost.currency } : null;
  return { input: t.input + u.inputTokens, output: t.output + u.outputTokens, total: t.total + u.totalTokens, cost };
}

const sumTokens = (all: (Tokens | null)[]) =>
  all.reduce<Tokens | null>((acc, t) => (t ? addTokens(acc, { inputTokens: t.input, outputTokens: t.output, totalTokens: t.total, ...(t.cost ? { cost: t.cost } : {}) }) : acc), null);

/** Whether some counted step reported no cost: then the run's cost is left out rather than shown short. */
const costMissing = (steps: StepFacts[]) => steps.some((s) => s.tokens && !s.tokens.cost);

/**
 * The facts of one run, from its record, its journal (log.jsonl, for queue times) and its agent steps' transcripts.
 * Pure: the caller reads the files (see readRunFacts). Steps are listed in the order they started; a subflow's steps
 * are in its own run, named by `childRun`.
 */
export function runFacts(detail: RunDetail, transcripts: Transcripts = {}, journal: JournalEvent[] = []): RunFacts {
  const { run } = detail;
  const until = run.endedAt ?? run.updatedAt;
  const queued = queuedTimes(journal);
  const sorted = [...detail.steps].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const outcomes = new Map<string, string | null>();
  for (const s of sorted) {
    const o = outcomeOf(s);
    if (o?.failed) outcomes.set(o.attempt, str((s.result as { error?: unknown }).error));
  }

  // Each visit's journaled steps: the visit itself, its retries, and its permission questions.
  const visits = new Map<string, { attempts: RunStep[]; questions: RunStep[] }>();
  for (const s of sorted) {
    if (outcomeOf(s) || /\/(outcome|wait|start)$/.test(s.name)) continue;
    const owner = attemptOf(s.name).step;
    const v = visits.get(owner) ?? { attempts: [], questions: [] };
    (isPermissionStep(s.name) ? v.questions : v.attempts).push(s);
    visits.set(owner, v);
  }

  const steps: StepFacts[] = [];
  for (const [name, { attempts, questions }] of visits) {
    if (!attempts.length) continue;
    const last = attempts.at(-1)!;
    const result = last.result as Record<string, unknown> | null;
    const value = (result?.value ?? null) as Record<string, unknown> | null;
    const failedAttempts = attempts
      .filter((a) => a.status === "failed" && !wasCancelled(a))
      .map((a) => ({ step: a.name, attempt: attemptOf(a.name).attempt, error: outcomes.get(a.name) ?? errorText(a.detail) }));
    const transcript = attempts.map((a) => lines(transcripts[a.name]));
    const permissions: PermissionFact[] = [
      ...questions.map((q) => {
        const answer = q.result as { choice?: unknown } | null;
        return { step: q.name, title: str(q.request?.title), allowed: answer ? answer.choice === "approve" : null, by: BY_PERSON, waitedMs: ms(q.startedAt, q.endedAt ?? until) };
      }),
      ...attempts.flatMap((a, i) =>
        transcript[i]
          .filter((u) => u.kind === "permission_answered" && u.by !== BY_PERSON)
          .map((u) => ({ step: a.name, title: str(u.title), allowed: typeof u.allowed === "boolean" ? u.allowed : null, by: String(u.by), waitedMs: null })),
      ),
    ];
    const askedPerson = questions.reduce((n, q) => n + ms(q.startedAt, q.endedAt ?? until), 0);
    const duration = attempts.reduce((n, a) => n + ms(a.startedAt, a.endedAt ?? until), 0);
    const queuedMs = attempts.reduce((n, a) => n + (queued.get(a.name) ?? 0), 0);
    const isAsk = last.kind === "ask";
    const choices = last.request?.choices ?? [];
    const first = choices.length ? (typeof choices[0] === "string" ? choices[0] : choices[0].value) : null;
    const choice = isAsk ? str(result?.choice) : null;
    const exit = isAsk ? choice : (str(value?.exit) ?? (typeof result?.code === "number" ? String(result.code) : null));
    steps.push({
      step: name,
      node: nodeIdOfStep(name),
      visit: visitOf(name),
      kind: last.kind,
      status: last.status,
      exit,
      reason: isAsk ? str(result?.reason) : null,
      rejected: isAsk && choice !== null && first !== null && choice !== first,
      attempts: attempts.length,
      failedAttempts,
      corrections: transcript.reduce((n, t) => n + correctionsIn(t), 0),
      permissions,
      workMs: isAsk ? 0 : Math.max(0, duration - queuedMs - askedPerson),
      queuedMs,
      personMs: isAsk ? duration : askedPerson,
      tokens: attempts.reduce<Tokens | null>((t, a) => addTokens(t, a.usage), null),
      models: attempts.flatMap((a) =>
        a.ran ? [{ step: a.name, agent: a.ran.agent, requested: a.ran.requested, reported: a.ran.reported, substitution: a.ran.substitution ?? null }] : [],
      ),
      childRun: /^child (\S+)$/.exec(last.detail ?? "")?.[1] ?? null,
    });
  }

  const nodes = new Map<string, string[]>();
  for (const s of steps) nodes.set(s.node, [...(nodes.get(s.node) ?? []), s.step]);
  const tokens = sumTokens(steps.map((s) => s.tokens));
  return {
    runId: run.runId,
    workflow: run.workflow,
    status: run.status,
    ending: endingOf(detail, steps),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: ms(run.startedAt, until),
    time: {
      agentMs: steps.reduce((n, s) => n + (s.kind === "agent" ? s.workMs : 0), 0),
      queuedMs: steps.reduce((n, s) => n + s.queuedMs, 0),
      personMs: steps.reduce((n, s) => n + s.personMs, 0),
    },
    tokens: tokens && costMissing(steps) ? { ...tokens, cost: null } : tokens,
    visits: [...nodes].map(([node, names]) => ({ node, count: names.length, steps: names })),
    failedAttempts: steps.flatMap((s) => s.failedAttempts),
    corrections: steps.filter((s) => s.corrections).map((s) => ({ step: s.step, count: s.corrections })),
    rejects: [
      ...steps.filter((s) => s.rejected).map((s) => ({ step: s.step, choice: s.exit!, reason: s.reason })),
      ...steps.flatMap((s) => s.permissions.filter((p) => p.by === BY_PERSON && p.allowed === false).map((p) => ({ step: p.step, choice: "deny", reason: null }))),
    ],
    permissions: steps.flatMap((s) => s.permissions),
    models: steps.flatMap((s) => s.models),
    steps,
  };
}

function endingOf(detail: RunDetail, steps: StepFacts[]): Ending {
  const { status, result, detail: why } = detail.run;
  if (isOpenRun(status) && status !== "paused") return { kind: "open", status };
  if (status === "completed") {
    const r = result as { ending?: unknown; message?: unknown } | null;
    return { kind: "end", node: str(r?.ending) ?? "", message: str(r?.message) };
  }
  const stoppedIn = (cancelled: boolean) => steps.filter((s) => s.status === "failed" && (s.failedAttempts.length === 0) === cancelled).at(-1)?.step ?? null;
  if (status === "cancelled") return { kind: "cancelled", step: stoppedIn(true), reason: why };
  return { kind: "failed", status, step: stoppedIn(false), error: errorText(why) };
}

/** Every transcript under a run folder's `steps/`, keyed by step name (`build/attempt-2` for `steps/build/attempt-2.jsonl`). */
function readTranscripts(dir: string): Transcripts {
  const root = join(dir, "steps");
  const out: Transcripts = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const file = join(d, f);
      if (statSync(file).isDirectory()) walk(file);
      else if (f.endsWith(".jsonl")) out[relative(root, file).slice(0, -".jsonl".length)] = readFileSync(file, "utf8");
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

/** The facts of the runner run in `dir`, reading its run.json (or its log, when run.json is unreadable), log.jsonl and transcripts. Undefined when there is no run there. */
export function readRunFacts(dir: string): RunFacts | undefined {
  const detail = readRun(dir);
  if (!detail) return undefined;
  const log = existsSync(join(dir, "log.jsonl")) ? readFileSync(join(dir, "log.jsonl"), "utf8") : "";
  return runFacts(detail, readTranscripts(dir), lines(log) as JournalEvent[]);
}
