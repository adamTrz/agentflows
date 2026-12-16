// A run's facts (#437): what happened, computed from what a runner run's folder already records (run.json, log.jsonl
// and the step transcripts). Phase 1 of docs/research/run-evaluation.md; the run page's scorecard (#438) and the retro
// (#440) read these. Read only: no format change, nothing written.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { attemptOf, isPermissionStep, nodeIdOfStep, outcomeOf } from "../model/flow.ts";
import { approves, BY_PERSON } from "../model/permission.ts";
import { readRun } from "../runner/host.ts";
import { NO_SCRUB, scrubText, type ScrubContext } from "../report.ts";
import { scrubContext } from "../report-facts.ts";
import { originOf } from "../home.ts";
import { flowIdOf } from "../compiler/compile.ts";
import { QUEUED, isOpenRun, type DroppedOption, type MappedOption, type RunDetail, type RunStatus, type RunStep, type Usage } from "../model/run.ts";

/**
 * How the run ended: at an End node; failed (paused or stopped on an error, `step` the step that failed); cancelled
 * (`step` the step it was in); or not yet, while the run is open. The End node's message is left out: it is the last
 * agent's text, as long as it wrote it, with paths in it (and the worktree's, on a worktree flow); the run page shows it.
 * A cancel's `reason` is the text the person gave, as typed.
 */
export type Ending =
  | { kind: "end"; node: string }
  | { kind: "failed"; status: RunStatus; step: string | null; error: string | null }
  | { kind: "cancelled"; step: string | null; reason: string | null }
  | { kind: "open"; status: RunStatus };

/**
 * One attempt of a step that failed. `step` is the attempt's own step name (`build`, `build/attempt-2`). `error` is the
 * error's first line, scrubbed (see Scrub) and cut: no stack trace, no folder of the machine it ran on, no key.
 */
export type FailedAttempt = { step: string; attempt: number; error: string | null };

/**
 * A permission question an agent asked during a step. `step` is the question's own step when a person answered it
 * (`build/permission-1`), else the attempt it came from; `tool` is the kind of tool call the agent asked for, as the
 * agent names it (`read`, `edit`, `execute`, `fetch`), null when it named none. The call's title and input are left
 * out: they carry the agent's command and paths. `by` is who answered: the person, the runtime mode, or the runner
 * itself; null, with `allowed` null, when nobody did (a question a cancel or a runner that died left open).
 * `waitedMs` is the time a person took to answer, null when no person answered.
 */
export type PermissionFact = { step: string; tool: ToolKind | null; allowed: boolean | null; by: string | null; waitedMs: number | null };

/** The tool kinds ACP defines; an agent that sends any other kind gets `other`. */
export const TOOL_KINDS = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];
const toolKind = (v: unknown): ToolKind | null => (typeof v !== "string" ? null : (TOOL_KINDS as readonly string[]).includes(v) ? (v as ToolKind) : "other");

/**
 * The agent and model one attempt of an agent step ran on, as the step records it (runner runs with real agents only).
 * `reported` is the agent's own word for its model, scrubbed and cut as an error is. With the flow's options the agent took (`options`) and the ones it dropped, with why (`dropped`, its `why` scrubbed
 * and cut as an error is: it may hold the agent's refusal text).
 */
export type ModelFact = {
  step: string;
  agent: string;
  requested: string | null;
  reported: string;
  substitution: { from: string; to: string } | null;
  options: MappedOption[];
  dropped: DroppedOption[];
};

/** Tokens of a step or a run; `cost` only where every attempt that reached an agent reported one, in the same currency. */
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
  /** A Human step's reason, when the person gave one: the person's text as typed. */
  reason: string | null;
  /**
   * A Human step answered with a choice the flow marks `requireReason`: the format's mark of a reject, a choice that
   * sends work back and says why. A routing answer (small, medium, large) is not one.
   */
  rejected: boolean;
  /** Times the step started, retries and reruns after a resume included. */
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

/** A Human step a person rejected (see StepFacts.rejected). A permission a person denied is in `permissions`, not here. */
export type Reject = { step: string; choice: string; reason: string | null };

export type RunFacts = {
  runId: string;
  workflow: string;
  status: RunStatus;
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

/** What an exit's id looks like; a condition's result is one. */
const EXIT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Takes what mustn't leave the machine out of an agent's or a tool's text: see scrubber. */
export type Scrub = (text: string) => string;

/** A `file://` link, whole. */
const FILE_URL = /\bfile:\/\/[^\s'"`<>()]+/gi;
/** A quoted absolute path, spaces and all: `'/Users/A B/x'`, `"C:\\x y\\z"`. */
const QUOTED_PATH = /(['"`])(?:[A-Za-z]:[\\/]|~[\\/]|\/)[^'"`\n]*\1/g;
/**
 * An absolute path, at least one folder deep, after a space, `:` (`cwd:/x/y`) or `=`, but not a URL's path. A folder's
 * name may hold spaces (`/Volumes/Work Disk/repo/x`): a word goes with the path while a `/` follows it, so prose after a
 * path whose next word has a slash in it (`/a/b to c/d`) goes too, which errs toward taking out. The last name can't be
 * told from the prose after it, so `/x/My File.txt` keeps `File.txt`.
 */
const MACHINE_PATH = /(?<![\w.\\/-])(?:[A-Za-z]:[\\/]|~[\\/]|\/)(?:[^\s\\/'"`()[\]<>]+(?: [^\s\\/'"`()[\]<>]+)*[\\/])+[^\s\\/'"`()[\]<>]*/g;

/**
 * The scrubber facts use: the report's (`scrubText`: the home and project folders, the run's inputs, secret
 * environment values, and anything shaped like a key or token), then any path left: a `file://` link, a quoted path, or
 * an absolute one, become `<path>`.
 */
export const scrubber =
  (ctx: ScrubContext = NO_SCRUB): Scrub =>
  (text) =>
    scrubText(text, ctx).text.replace(FILE_URL, "<path>").replace(QUOTED_PATH, "$1<path>$1").replace(MACHINE_PATH, "<path>");

/** Facts keep this many characters of an error, after scrubbing. */
const ERROR_LIMIT = 500;

/** Text from an agent or a tool as facts keep it: its first line, scrubbed, cut. */
const cleanText = (text: string | null, scrub: Scrub) => {
  if (text === null) return null;
  const out = scrub(text.split("\n")[0].trim().slice(0, 4 * ERROR_LIMIT));
  return out.length > ERROR_LIMIT ? `${out.slice(0, ERROR_LIMIT)} [cut]` : out;
};

/** The message a journaled failure carries: `Cause([Fail(Error: x)])` -> `x`; a defect's stack (`Die(Error: x\n    at ...)`) is cut. */
const errorMessage = (detail: string | null) => (detail ? (/Error: (.*?)\)\]\)$/s.exec(detail)?.[1] ?? detail).split("\n")[0].trim() : null);

/** A step a run cancel stopped: it didn't fail on its own. */
const wasCancelled = (s: RunStep) => errorMessage(s.detail) === "cancelled";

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

/**
 * What the journal says about each step's time: how long it ran (`step_started` to its end, as often as it started),
 * how long it waited for an agent slot (`step_queued` to its next event), the child run a subflow step started, and
 * each time it failed: a step a resume ran again under the same name keeps the failure that paused the run.
 * A runner that died leaves spans open: they close at the last event before `run_resumed`, so the time the runner was
 * down doesn't count. Spans still open at the end close at `until`.
 */
function timeline(journal: JournalEvent[], until: string, errorText: (detail: string | null) => string | null) {
  const ran = new Map<string, number>();
  const queued = new Map<string, number>();
  const child = new Map<string, string>();
  const failures = new Map<string, string[]>();
  const running = new Map<string, string>();
  const waiting = new Map<string, string>();
  const add = (into: Map<string, number>, step: string, from: string, to: string) => into.set(step, (into.get(step) ?? 0) + ms(from, to));
  const closeAll = (at: string) => {
    for (const [step, from] of running) add(ran, step, from, at);
    for (const [step, from] of waiting) add(queued, step, from, at);
    running.clear();
    waiting.clear();
  };
  let last = until;
  for (const e of journal) {
    if (e.event === "run_resumed") closeAll(last);
    last = e.at;
    if (!e.step) continue;
    if (e.event === "step_queued") waiting.set(e.step, e.at);
    else if (waiting.has(e.step) && !(e.event === "step_updated" && e.set?.detail === QUEUED)) {
      add(queued, e.step, waiting.get(e.step)!, e.at);
      waiting.delete(e.step);
    }
    if (e.event === "step_failed") {
      const detail = str(e.set?.detail);
      if (errorMessage(detail) !== "cancelled") failures.set(e.step, [...(failures.get(e.step) ?? []), errorText(detail) ?? ""]);
    }
    if (e.event === "step_started") running.set(e.step, e.at);
    else if ((e.event === "step_completed" || e.event === "step_failed") && running.has(e.step)) {
      add(ran, e.step, running.get(e.step)!, e.at);
      running.delete(e.step);
    }
    const detail = e.event === "step_updated" ? str(e.set?.detail) : null;
    const id = detail && /^child (\S+)$/.exec(detail)?.[1];
    if (id) child.set(e.step, id);
  }
  closeAll(until);
  return { ran, queued, child, failures };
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


/**
 * The facts of one run, from its record, its journal (log.jsonl: queue times, time across a runner restart, subflow
 * runs) and its agent steps' transcripts. Without a journal, a step's time is its startedAt to endedAt, which spans any
 * time the runner was down. Pure: the caller reads the files (see readRunFacts). Steps are listed in the order they started; a subflow's steps
 * are in its own run, named by `childRun`.
 * `ends` are the ids of the flow's End nodes, when the run folder's compiled flow says (see endNodesOf): an End step's
 * result is its message, never an exit. Without them, an End step is told by being the run's ending, or by a result
 * that doesn't look like an exit's id.
 */
export function runFacts(detail: RunDetail, transcripts: Transcripts = {}, journal: JournalEvent[] = [], scrub: Scrub = scrubber(), ends: ReadonlySet<string> | null = null): RunFacts {
  const { run } = detail;
  const until = run.endedAt ?? run.updatedAt;
  const errorText = (d: string | null) => cleanText(errorMessage(d), scrub);
  const times = timeline(journal, until, errorText);
  // The End node the run reached: its step's result is the End message, not an exit.
  const endedAt = run.status === "completed" ? str((run.result as { ending?: unknown } | null)?.ending) : null;
  const spent = (s: RunStep) => (journal.length ? (times.ran.get(s.name) ?? 0) : ms(s.startedAt, s.endedAt ?? until));
  // Steps whose last attempt failed without the flow handling it, for the ending: whether a cancel stopped it, and when.
  const stopped: { step: string; cancelled: boolean; at: string }[] = [];
  // Agent steps that reached an agent (a session or usage): only their cost counts toward the run's.
  const reached = new Set<string>();
  const sorted = [...detail.steps].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const outcomes = new Map<string, string | null>();
  for (const s of sorted) {
    const o = outcomeOf(s);
    if (o?.failed) outcomes.set(o.attempt, cleanText(str((s.result as { error?: unknown }).error), scrub));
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
    // An attempt with an `/outcome` failed into a retry or the failed exit, which the flow handles; the last attempt runs bare.
    if (last.status === "failed" && !outcomes.has(last.name)) stopped.push({ step: name, cancelled: wasCancelled(last), at: last.endedAt ?? until });
    const result = last.result as Record<string, unknown> | null;
    const value = (result?.value ?? null) as Record<string, unknown> | null;
    const failedAttempts = attempts.flatMap((a) => {
      const failed: (string | null)[] = journal.length ? (times.failures.get(a.name) ?? []) : a.status === "failed" && !wasCancelled(a) ? [errorText(a.detail)] : [];
      // A command attempt that exited non-zero completes; its outcome says it failed.
      if (!failed.length && outcomes.has(a.name)) failed.push(outcomes.get(a.name) ?? null);
      return failed.map((error) => ({ step: a.name, attempt: attemptOf(a.name).attempt, error: error || null }));
    });
    const transcript = attempts.map((a) => lines(transcripts[a.name]));
    const answered = (attempt: string) => transcript[attempts.findIndex((a) => a.name === attempt)]?.filter((u) => u.kind === "permission_answered") ?? [];
    const attemptOfQuestion = (q: RunStep) => q.name.replace(/\/permission-\d+$/, "");
    const isAnswered = (q: RunStep) => q.status === "completed" && !!(q.result as { choice?: unknown } | null)?.choice;
    const permissions: PermissionFact[] = [
      ...questions.map((q) => {
        const answer = q.result as { choice?: unknown } | null;
        // The transcript records each question a person answered, in turn; one left open (a runner that died with it
        // open, a cancel) has no line. So the i-th answered question of the attempt is its i-th person line.
        const mine = questions.filter((x) => attemptOfQuestion(x) === attemptOfQuestion(q) && isAnswered(x));
        const line = isAnswered(q) ? answered(attemptOfQuestion(q)).filter((u) => u.by === BY_PERSON)[mine.indexOf(q)] : undefined;
        if (!isAnswered(q)) return { step: q.name, tool: null, allowed: null, by: null, waitedMs: null };
        return { step: q.name, tool: toolKind(line?.toolKind), allowed: approves(answer!.choice), by: BY_PERSON, waitedMs: spent(q) };
      }),
      ...attempts.flatMap((a) =>
        answered(a.name)
          .filter((u) => u.by !== BY_PERSON)
          .map((u) => ({ step: a.name, tool: toolKind(u.toolKind), allowed: typeof u.allowed === "boolean" ? u.allowed : null, by: String(u.by), waitedMs: null })),
      ),
    ];
    const askedPerson = questions.reduce((n, q) => n + spent(q), 0);
    const duration = attempts.reduce((n, a) => n + spent(a), 0);
    const queuedMs = attempts.reduce((n, a) => n + (times.queued.get(a.name) ?? 0), 0);
    const isAsk = last.kind === "ask";
    const choice = isAsk ? str(result?.choice) : null;
    const picked = (last.request?.choices ?? []).find((c) => typeof c !== "string" && c.value === choice);
    // An agent's exit, a command's exit code, or the exit a condition picked (its result is the exit itself). An End
    // node's result is its message, agent text that isn't an exit: left out, as is any result that isn't an exit's id.
    const named = str(last.result);
    const isEnd = last.kind === "step" && (ends ? ends.has(nodeIdOfStep(name)) : nodeIdOfStep(name) === endedAt);
    const exit = isAsk ? choice : (str(value?.exit) ?? (typeof result?.code === "number" ? String(result.code) : !isEnd && named && EXIT_ID.test(named) ? named : null));
    const ranAttempts = attempts.filter((a) => a.threadId || a.usage);
    if (last.kind === "agent" && ranAttempts.length) reached.add(name);
    const stepTokens = attempts.reduce<Tokens | null>((t, a) => addTokens(t, a.usage), null);
    steps.push({
      step: name,
      node: nodeIdOfStep(name),
      visit: visitOf(name),
      kind: last.kind,
      status: last.status,
      exit,
      reason: isAsk ? str(result?.reason) : null,
      rejected: isAsk && typeof picked === "object" && picked.requireReason === true,
      attempts: attempts.reduce((n, a) => n + a.attempts, 0),
      failedAttempts,
      corrections: transcript.reduce((n, t) => n + correctionsIn(t), 0),
      permissions,
      workMs: isAsk ? 0 : Math.max(0, duration - queuedMs - askedPerson),
      queuedMs,
      personMs: isAsk ? duration : askedPerson,
      // An attempt that reached its agent and reported no cost leaves the step's cost out, rather than short.
      tokens: stepTokens && ranAttempts.some((a) => !a.usage?.cost) ? { ...stepTokens, cost: null } : stepTokens,
      models: attempts.flatMap((a) =>
        a.ran
          ? [
              {
                step: a.name,
                agent: a.ran.agent,
                requested: a.ran.requested,
                reported: cleanText(a.ran.reported, scrub) ?? "",
                substitution: a.ran.substitution ?? null,
                options: a.ran.options ?? [],
                dropped: (a.ran.dropped ?? []).map((d) => ({ ...d, why: cleanText(d.why, scrub) ?? "" })),
              },
            ]
          : [],
      ),
      childRun: times.child.get(name) ?? /^child (\S+)$/.exec(last.detail ?? "")?.[1] ?? null,
    });
  }

  const nodes = new Map<string, string[]>();
  for (const s of steps) nodes.set(s.node, [...(nodes.get(s.node) ?? []), s.step]);
  const tokens = sumTokens(steps.map((s) => s.tokens));
  return {
    runId: run.runId,
    workflow: run.workflow,
    status: run.status,
    ending: endingOf(detail, stopped, errorText),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: ms(run.startedAt, until),
    time: {
      agentMs: steps.reduce((n, s) => n + (s.kind === "agent" ? s.workMs : 0), 0),
      queuedMs: steps.reduce((n, s) => n + s.queuedMs, 0),
      personMs: steps.reduce((n, s) => n + s.personMs, 0),
    },
    tokens: tokens && steps.some((s) => reached.has(s.step) && !s.tokens?.cost) ? { ...tokens, cost: null } : tokens,
    visits: [...nodes].map(([node, names]) => ({ node, count: names.length, steps: names })),
    failedAttempts: steps.flatMap((s) => s.failedAttempts),
    corrections: steps.filter((s) => s.corrections).map((s) => ({ step: s.step, count: s.corrections })),
    rejects: steps.filter((s) => s.rejected).map((s) => ({ step: s.step, choice: s.exit!, reason: s.reason })),
    permissions: steps.flatMap((s) => s.permissions),
    models: steps.flatMap((s) => s.models),
    steps,
  };
}

function endingOf(detail: RunDetail, stopped: { step: string; cancelled: boolean; at: string }[], errorText: (detail: string | null) => string | null): Ending {
  const { status, result, detail: why } = detail.run;
  if (isOpenRun(status) && status !== "paused") return { kind: "open", status };
  if (status === "completed") {
    return { kind: "end", node: str((result as { ending?: unknown } | null)?.ending) ?? "" };
  }
  // The latest to end, since parallel branches end out of start order.
  const latest = (of: typeof stopped) => of.toSorted((a, b) => a.at.localeCompare(b.at)).at(-1)?.step ?? null;
  const stoppedIn = (cancelled: boolean) => latest(stopped.filter((s) => s.cancelled === cancelled));
  // A paused run cancelled before its runner ran the failed step again: the run was still sitting in that step.
  if (status === "cancelled") return { kind: "cancelled", step: stoppedIn(true) ?? latest(stopped), reason: why };
  // A flow that stops itself (a Human step not answered in time, a subflow that didn't finish) interrupts the steps
  // still running, which the journal records as cancelled: the run stopped in the latest of them.
  return { kind: "failed", status, step: stoppedIn(false) ?? (status === "stopped" ? stoppedIn(true) : null), error: errorText(why) };
}

/** Every transcript under a run folder's `steps/`, keyed by step name (`build/attempt-2` for `steps/build/attempt-2.jsonl`). */
function readTranscripts(dir: string): Transcripts {
  const root = join(dir, "steps");
  const out: Transcripts = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const file = join(d, f);
      if (statSync(file).isDirectory()) walk(file);
      else if (f.endsWith(".jsonl")) out[relative(root, file).split(sep).join("/").slice(0, -".jsonl".length)] = readFileSync(file, "utf8");
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

/**
 * The facts of the runner run in `dir`, reading its run.json (or its log, when run.json is unreadable), log.jsonl and
 * transcripts, scrubbed as a problem report is on this machine (its home folder, the run's project and inputs, secret
 * environment values). Undefined when there is no run there.
 */
export function readRunFacts(dir: string): RunFacts | undefined {
  const detail = readRun(dir);
  if (!detail) return undefined;
  const log = existsSync(join(dir, "log.jsonl")) ? readFileSync(join(dir, "log.jsonl"), "utf8") : "";
  return runFacts(detail, readTranscripts(dir), lines(log) as JournalEvent[], scrubber(scrubContext({ run: detail, origin: originOf })), endNodesOf(dir, detail.run.workflow));
}

/**
 * The End node ids of a run's flow, from the flow the run folder's workflow.ts compiled in (its `const FLOWS = {...};`
 * JSON, src/compiler/compile.ts). Null when there is no workflow.ts or it can't be read.
 */
export function endNodesOf(dir: string, workflow: string): Set<string> | null {
  try {
    const source = readFileSync(join(dir, "workflow.ts"), "utf8");
    const start = source.indexOf("const FLOWS = ");
    const end = source.indexOf("\n};\n", start);
    if (start < 0 || end < 0) return null;
    const flows = JSON.parse(source.slice(start + "const FLOWS = ".length, end + 2)) as Record<string, { nodes?: { id: string; kind: string }[] }>;
    const nodes = flows[flowIdOf(workflow)]?.nodes;
    return nodes ? new Set(nodes.filter((n) => n.kind === "end").map((n) => n.id)) : null;
  } catch {
    return null;
  }
}
