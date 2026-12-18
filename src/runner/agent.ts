// The runner's agent seam (spec D-v2-4): a backend opens a session, prompts it, reports updates and closes it.
// The correction loop and the step timeout live here once, for every backend.
import { Duration, Effect } from "effect";
import { APPROVING_MODES, type RuntimeMode } from "../model/flow.ts";
import { BY_FOLDERS, BY_PERSON, BY_STEP_APPROVAL, offersOnce, sameKind, type PermissionDetails } from "../model/permission.ts";
import { readsInside } from "./read-scope.ts";
import type { Usage } from "../model/run.ts";

export type { Usage };

/** Something the session reports while it works: transcript text, tool calls, usage, permission requests. */
export type SessionUpdate = { kind: string } & Record<string, unknown>;

/** Why a backend's signal aborted, as `signal.reason`: the run was cancelled, or the step ran out of time. */
export type AbortReason = "cancel" | "timeout";

/** How a step answers its agent's permission requests (ADR-0006). */
export { RUNTIME_MODES, type RuntimeMode } from "../model/flow.ts";

/** A permission request in words a person can judge: the tool call's title and what it would do. */
export type PermissionRequest = { title: string; text: string; toolKind?: string; details?: PermissionDetails };

/** A permission request's answer: `always` is "approve for this step", which the runner keeps for the step's later requests of the same kind (#478). */
export type PermissionAnswer = { allowed: boolean; always?: boolean };

export type OpenSession = {
  runId: string;
  step: string;
  nodeId: string;
  /** Another step's session to continue, for a node with `continueThreadOf`. */
  continueThread?: string;
  /** This step's own session, left open by a runner that died, to continue in a new agent process. */
  resume?: string;
  /** Told of every process group the backend starts (with a temp folder it owns) and ends, so a resumed runner can kill one a dead runner left and remove its folder. */
  group?: { started: (pgid: number, tmp?: string) => void; ended: (pgid: number) => void };
  /** The folder the session works in: the step's workspace, or for a continued session the one it opened in. */
  cwd: string;
  /** More folders the step's agent may read and search in without asking: the run's own files folder (#478). */
  readable?: string[];
  /** The step's agent options as the walker gave them, with a continued session's model: project, model, workspace, modes. */
  options: Record<string, unknown>;
  /** JSON Schema of the result the step accepts, for the backend's submit tool. Absent when the step takes the reply text. */
  outputSchema?: object;
  /** The node's runtime mode, or the per-user default. */
  runtimeMode: RuntimeMode;
  /** Receives updates from the moment the session starts opening, so a replayed history is kept too. */
  onUpdate: (update: SessionUpdate) => void;
  /** Answers one of the agent's permission requests. Rejects when the signal aborts first. */
  permission: (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionAnswer>;
};

/** Adds a turn's tokens to the step's; the cost is the latest one reported, a total for this agent process only (a continued session's cost restarts, seen on Claude). */
export function addUsage(sum: Usage | undefined, turn: Usage): Usage {
  if (!sum) return { ...turn };
  const add = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
  const out: Usage = { inputTokens: sum.inputTokens + turn.inputTokens, outputTokens: sum.outputTokens + turn.outputTokens, totalTokens: sum.totalTokens + turn.totalTokens };
  const read = add(sum.cachedReadTokens, turn.cachedReadTokens);
  const write = add(sum.cachedWriteTokens, turn.cachedWriteTokens);
  if (read !== undefined) out.cachedReadTokens = read;
  if (write !== undefined) out.cachedWriteTokens = write;
  const cost = turn.cost ?? sum.cost;
  if (cost) out.cost = cost;
  return out;
}

/** Adds the usage of a step's next attempt, in another agent process: tokens and costs both add up. */
// A resumed session's cost restarts at zero in the new agent process: Claude reported 0.0217 then 0.0035 USD for a session continued in a second process (#26).
// shortcut: no contract test pins that, so an adapter upgrade that carries the cost over would double count; add one to test:contract on the next adapter upgrade.
// shortcut: a turn in flight when the runner dies is not counted (its tokens come with the prompt response, its cost is journaled at turn end), and an earlier cost in another currency is dropped; journal mid-turn cost if that gap shows on real runs.
export function addAttempt(sum: Usage | undefined, attempt: Usage): Usage {
  if (!sum) return { ...attempt };
  const out = addUsage(sum, attempt);
  if (sum.cost && attempt.cost && sum.cost.currency === attempt.cost.currency) out.cost = { amount: sum.cost.amount + attempt.cost.amount, currency: sum.cost.currency };
  return out;
}

export type SessionOption = { id: string; category?: string; values: string[] };

export type AgentSession = {
  id: string;
  /** The session's config options (mode, permissions, model) and the values each offers, once the session is set up. */
  options?: SessionOption[];
  /**
   * One turn. `output` is the last result the agent submitted during it, `reply` its final text, `usage` what the turn used.
   * A turn that fails may reject with an error carrying `usage`. When the signal aborts, the backend asks the agent to stop
   * and still settles with whatever the turn ended with; the runner bounds that wait by `cancelGrace`. `cutShort` says why a turn did not end normally, when the backend knows.
   */
  prompt(text: string, signal: AbortSignal): Promise<{ stopReason: string; output?: unknown; reply?: string; usage?: Usage; cutShort?: string }>;
  close(): Promise<void>;
};

export type AgentBackend = {
  id: string;
  /** How long a turn may take to stop after its signal aborts, in milliseconds. */
  cancelGrace?: number;
  /** Its sessions work in real folders: the host makes `worktree` workspaces and checks a session's folder still exists. */
  folders?: boolean;
  /** The signal aborts with an `AbortReason`. A session that resolves after the abort is closed by the runner. */
  open(o: OpenSession, signal: AbortSignal): Promise<AgentSession>;
};

/** Decodes a submitted result: the value, or why it does not fit. */
export type DecodeOutput = (output: unknown) => { ok: true; value: unknown } | { ok: false; misfit: string };

const CORRECTIONS = 2;
const CLOSE_LIMIT_MS = 5000;
const CANCEL_GRACE_MS = 10_000;

// Worded as T3's correction prompts, with Flows' tool name.
const correctionPrompt = (misfit: string | undefined) =>
  misfit === undefined
    ? "Your turn ended without an accepted result. Do not redo the work: call `submit_output` now with the result of what you did."
    : `The result you submitted does not fit: ${misfit}\nDo not redo the work: call \`submit_output\` again with a corrected result.`;

/** The first prompt to a resumed session: the turn that was running when the runner died never reported back, and its tools were killed. */
export const resumePrompt = (submit: boolean) =>
  `Your session was interrupted and any tool call that was running was stopped, so it may not have finished. Check the state of the work, finish what is left without redoing what is done, then ${submit ? "call `submit_output` with the result" : "reply with the result"}.`;

/** The step's clock: fires once after `ms` of running time; time while paused does not count. Pauses nest. */
export function stepClock(ms: number, fire: () => void) {
  let left = ms;
  let since = 0;
  let paused = 0;
  let done = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    since = Date.now();
    timer = setTimeout(() => ((done = true), fire()), left);
  };
  arm();
  return {
    pause: () => {
      if (done || paused++ > 0) return;
      clearTimeout(timer);
      left -= Date.now() - since;
    },
    resume: () => {
      if (done || --paused > 0) return;
      arm();
    },
    stop: () => ((done = true), clearTimeout(timer)),
  };
}

/** A signal that follows `parent` until `release` is called. */
function follow(parent: AbortSignal) {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort(parent.reason);
  if (parent.aborted) abort();
  else parent.addEventListener("abort", abort, { once: true });
  return { signal: ctrl.signal, release: () => parent.removeEventListener("abort", abort) };
}

type Turn = Awaited<ReturnType<AgentSession["prompt"]>>;

/**
 * Opens a session, prompts the brief, and asks again up to twice until a submitted result decodes.
 * Without `decode` the reply text is the result, as on T3. Only a turn that ended normally counts.
 * The limit covers opening and every prompt, and pauses while a permission question is open. When it runs out, the
 * turn is cancelled and an accepted result that lands within the grace period still completes the step (SPEC 6).
 * On a run cancel the turn is cancelled too and waited for, so its result and usage reach the transcript, then discarded.
 * The session is closed on every outcome, within CLOSE_LIMIT_MS.
 */
export const runSession = (
  backend: AgentBackend,
  open: Omit<OpenSession, "onUpdate" | "permission">,
  brief: string,
  decode: DecodeOutput | undefined,
  limit: Duration.Input,
  on: {
    opened: (sessionId: string) => void;
    update: (update: SessionUpdate) => void;
    usage?: (total: Usage) => void;
    /** Asks a person about a permission request. Rejects when the signal aborts. */
    ask: (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionAnswer>;
  },
) =>
  Effect.callback<{ value: unknown; thread: string }, unknown>((resume, interrupted) => {
    const done = drive(backend, open, brief, decode, limit, on, interrupted);
    done.then(
      (v) => resume(Effect.succeed(v)),
      (e) => resume(Effect.fail(e)),
    );
    // An interrupted step waits for its cancelled turn and its close.
    return Effect.promise(() => done.catch(() => {}));
  });

async function drive(
  backend: AgentBackend,
  open: Omit<OpenSession, "onUpdate" | "permission">,
  brief: string,
  decode: DecodeOutput | undefined,
  limit: Duration.Input,
  on: Parameters<typeof runSession>[5],
  interrupted: AbortSignal,
) {
  const update = (u: SessionUpdate) => {
    try {
      on.update(u);
    } catch {}
  };
  const stop = new AbortController();
  const clock = stepClock(Duration.toMillis(limit), () => stop.abort("timeout" satisfies AbortReason));
  const cancel = () => stop.abort("cancel" satisfies AbortReason);
  if (interrupted.aborted) cancel();
  else interrupted.addEventListener("abort", cancel, { once: true });
  const stopped = new Promise<void>((r) => stop.signal.addEventListener("abort", () => r(), { once: true }));
  const grace = backend.cancelGrace ?? CANCEL_GRACE_MS;
  const timedOut = () => new Error(`timed out after ${limit}`);
  const stopError = () => (stop.signal.reason === "timeout" ? timedOut() : new Error("cancelled"));

  // The transcript already holds the request's tool call, so its answer line keeps only the words.
  const answered = ({ details: _, ...words }: PermissionRequest) => words;
  // What a person approved for this step (#478). Kept per attempt: a redone or resumed step asks again.
  const approvedForStep = new Set<string>();
  const permission = async (request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> => {
    // Fails closed: only a mode known to approve skips the person.
    if (APPROVING_MODES.includes(open.runtimeMode)) {
      update({ kind: "permission_answered", ...answered(request), allowed: true, by: open.runtimeMode });
      return { allowed: true };
    }
    // The runner allows a request itself only for one call: allowing one that offers no allow-once picks the agent's
    // allow-always, which can outlast the step (#478).
    const once = offersOnce(request.details);
    // A read or search inside the step's folder or the run's own files asks nobody (#478, ADR-0006).
    if (once && readsInside(request.details, open.cwd, [open.cwd, ...(open.readable ?? [])])) {
      update({ kind: "permission_answered", ...answered(request), allowed: true, by: BY_FOLDERS });
      return { allowed: true };
    }
    const kind = sameKind(request.details, request.title);
    if (once && approvedForStep.has(kind)) {
      update({ kind: "permission_answered", ...answered(request), allowed: true, by: BY_STEP_APPROVAL });
      return { allowed: true };
    }
    clock.pause();
    try {
      const answer = await on.ask(request, signal);
      update({ kind: "permission_answered", ...answered(request), allowed: answer.allowed, ...(answer.always ? { always: true } : {}), by: BY_PERSON });
      if (answer.allowed && answer.always) approvedForStep.add(kind);
      return answer;
    } finally {
      clock.resume();
    }
  };

  /** The turn's outcome; once the step stops, it gets `grace` more to settle. */
  const settle = (turn: Promise<Turn>) => {
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const cutoff = stopped.then(
      () =>
        new Promise<never>((_, reject) => {
          if (!over) timer = setTimeout(() => reject(stopError()), grace);
        }),
    );
    return Promise.race([turn, cutoff]).finally(() => ((over = true), clearTimeout(timer)));
  };

  let session: AgentSession | undefined;
  try {
    const opening = follow(stop.signal);
    const pending = backend.open({ ...open, onUpdate: update, permission }, opening.signal);
    let isOpen = false;
    session = await Promise.race([
      pending.then((s) => ((isOpen = true), s)),
      stopped.then(() => {
        if (isOpen) return new Promise<never>(() => {});
        // A session that opens after the abort is closed when it does.
        pending.then((s) => s.close()).catch(() => {});
        throw stopError();
      }),
    ]).finally(opening.release);
    on.opened(session.id);
    let text = brief;
    let usage: Usage | undefined;
    const count = (u: Usage | undefined) => u && on.usage?.((usage = addUsage(usage, u)));
    for (let correction = 0; ; correction++) {
      if (stop.signal.aborted) throw stopError();
      update({ kind: "prompt", text });
      const prompting = follow(stop.signal);
      const turn = await settle(session.prompt(text, prompting.signal))
        .catch((e) => {
          count((e as { usage?: Usage } | undefined)?.usage);
          throw stop.signal.aborted ? stopError() : e;
        })
        .finally(prompting.release);
      count(turn.usage);
      if (stop.signal.reason === "cancel") {
        update({ kind: "late_result", stopReason: turn.stopReason, discarded: "the run was cancelled" });
        throw stopError();
      }
      if (stop.signal.reason === "timeout") {
        const decoded = decode && turn.output !== undefined ? decode(turn.output) : undefined;
        if (decoded?.ok) {
          update({ kind: "late_result", stopReason: turn.stopReason, accepted: true });
          return { value: decoded.value, thread: session.id };
        }
        update({ kind: "late_result", stopReason: turn.stopReason, discarded: "no accepted result" });
        throw timedOut();
      }
      if (turn.stopReason !== "end_turn") throw new Error(`the agent's turn was cut short: ${turn.cutShort ?? turn.stopReason}`);
      if (!decode) return { value: turn.reply ?? "", thread: session.id };
      let misfit: string | undefined;
      if (turn.output !== undefined) {
        const decoded = decode(turn.output);
        if (decoded.ok) return { value: decoded.value, thread: session.id };
        misfit = decoded.misfit;
      }
      if (correction >= CORRECTIONS)
        throw new Error(misfit === undefined ? "the agent did not return a result: its turn ended with none accepted" : `the agent's result did not fit: ${misfit}`);
      text = correctionPrompt(misfit);
    }
  } finally {
    clock.stop();
    interrupted.removeEventListener("abort", cancel);
    if (session) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        session.close(),
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`close took over ${CLOSE_LIMIT_MS / 1000} seconds`)), CLOSE_LIMIT_MS))),
      ])
        .catch((e) => update({ kind: "close_failed", error: String(e instanceof Error ? e.message : e) }))
        .finally(() => clearTimeout(timer));
    }
  }
}
