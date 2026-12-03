// The runner's agent seam (spec D-v2-4): a backend opens a session, prompts it, reports updates and closes it.
// The correction loop and the step timeout live here once, for every backend.
import { Duration, Effect, Option } from "effect";
import type { Usage } from "../model/run.ts";

export type { Usage };

/** Something the session reports while it works: transcript text, tool calls, usage, permission requests. */
export type SessionUpdate = { kind: string } & Record<string, unknown>;

/** Why a backend's signal aborted, as `signal.reason`: the run was cancelled, or the step ran out of time. */
export type AbortReason = "cancel" | "timeout";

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
  /** The step's agent options as the walker gave them: project, model, workspace, modes. */
  options: Record<string, unknown>;
  /** JSON Schema of the result the step accepts, for the backend's submit tool. Absent when the step takes the reply text. */
  outputSchema?: object;
  /** Receives updates from the moment the session starts opening, so a replayed history is kept too. */
  onUpdate: (update: SessionUpdate) => void;
};

/** Adds a turn's tokens to the step's; the cost is the latest one reported. */
// shortcut: a continued thread (#26) carries the earlier steps' cost in its running total; subtract the cost at open when that lands.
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
// shortcut: a resumed session's cost is taken to restart at zero in the new agent process; if the contract tests (#24) show it carries over, subtract the cost at open.
// shortcut: a turn in flight when the runner dies is not counted (its tokens come with the prompt response, its cost is journaled at turn end), and an earlier cost in another currency is dropped; journal mid-turn cost if that gap shows on real runs.
export function addAttempt(sum: Usage | undefined, attempt: Usage): Usage {
  if (!sum) return { ...attempt };
  const out = addUsage(sum, attempt);
  if (sum.cost && attempt.cost && sum.cost.currency === attempt.cost.currency) out.cost = { amount: sum.cost.amount + attempt.cost.amount, currency: sum.cost.currency };
  return out;
}

export type AgentSession = {
  id: string;
  /** One turn. `output` is the last result the agent submitted during it, `reply` its final text, `usage` what the turn used. A turn that fails may reject with an error carrying `usage`. */
  prompt(text: string, signal: AbortSignal): Promise<{ stopReason: string; output?: unknown; reply?: string; usage?: Usage }>;
  close(): Promise<void>;
};

export type AgentBackend = {
  id: string;
  /** The signal aborts with an `AbortReason`. A session that resolves after the abort is closed by the runner. */
  open(o: OpenSession, signal: AbortSignal): Promise<AgentSession>;
};

/** Decodes a submitted result: the value, or why it does not fit. */
export type DecodeOutput = (output: unknown) => { ok: true; value: unknown } | { ok: false; misfit: string };

const CORRECTIONS = 2;
const CLOSE_LIMIT = "5 seconds";

// Worded as T3's correction prompts, with Flows' tool name.
const correctionPrompt = (misfit: string | undefined) =>
  misfit === undefined
    ? "Your turn ended without an accepted result. Do not redo the work: call `submit_output` now with the result of what you did."
    : `The result you submitted does not fit: ${misfit}\nDo not redo the work: call \`submit_output\` again with a corrected result.`;

/** The first prompt to a resumed session: the turn that was running when the runner died never reported back, and its tools were killed. */
export const resumePrompt = (submit: boolean) =>
  `Your session was interrupted and any tool call that was running was stopped, so it may not have finished. Check the state of the work, finish what is left without redoing what is done, then ${submit ? "call `submit_output` with the result" : "reply with the result"}.`;

/**
 * Opens a session, prompts the brief, and asks again up to twice until a submitted result decodes.
 * Without `decode` the reply text is the result, as on T3. Only a turn that ended normally counts.
 * The limit covers opening and every prompt; the session is closed on every outcome, within CLOSE_LIMIT.
 */
export const runSession = (
  backend: AgentBackend,
  open: Omit<OpenSession, "onUpdate">,
  brief: string,
  decode: DecodeOutput | undefined,
  limit: Duration.Input,
  on: { opened: (sessionId: string) => void; update: (update: SessionUpdate) => void; usage?: (total: Usage) => void },
) =>
  Effect.suspend(() => {
    let reason: AbortReason = "cancel";
    const update = (u: SessionUpdate) => {
      try {
        on.update(u);
      } catch {}
    };
    // Effect's own signal aborts on any interruption; this one says which.
    const withReason = <A>(f: (signal: AbortSignal) => Promise<A>) =>
      Effect.tryPromise({
        try: (outer) => {
          const ctrl = new AbortController();
          outer.addEventListener("abort", () => ctrl.abort(reason), { once: true });
          return f(ctrl.signal);
        },
        catch: (e) => e,
      });
    const close = (s: AgentSession) =>
      Effect.interruptible(Effect.tryPromise(() => s.close())).pipe(
        Effect.timeoutOption(CLOSE_LIMIT),
        Effect.flatMap((closed) => (Option.isNone(closed) ? Effect.fail(new Error(`close took over ${CLOSE_LIMIT}`)) : Effect.void)),
        Effect.catch((e) => Effect.sync(() => update({ kind: "close_failed", error: String(e) }))),
      );
    const work = Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Effect.acquireRelease(
          Effect.interruptible(
            withReason((signal) =>
              backend.open({ ...open, onUpdate: update }, signal).then((s) => {
                if (signal.aborted) void s.close().catch(() => {});
                return s;
              }),
            ),
          ),
          close,
        );
        on.opened(session.id);
        let text = brief;
        let usage: Usage | undefined;
        for (let correction = 0; ; correction++) {
          update({ kind: "prompt", text });
          const turn = yield* withReason((signal) => session.prompt(text, signal)).pipe(
            Effect.tapError((e) =>
              Effect.sync(() => {
                const failed = (e as { usage?: Usage } | undefined)?.usage;
                if (failed) on.usage?.((usage = addUsage(usage, failed)));
              }),
            ),
          );
          if (turn.usage) {
            usage = addUsage(usage, turn.usage);
            on.usage?.(usage);
          }
          if (turn.stopReason !== "end_turn") return yield* Effect.fail(new Error(`the agent's turn was cut short: ${turn.stopReason}`));
          if (!decode) return { value: turn.reply ?? "", thread: session.id };
          let misfit: string | undefined;
          if (turn.output !== undefined) {
            const decoded = decode(turn.output);
            if (decoded.ok) return { value: decoded.value, thread: session.id };
            misfit = decoded.misfit;
          }
          if (correction >= CORRECTIONS)
            return yield* Effect.fail(new Error(misfit === undefined ? "the agent did not return a result: its turn ended with none accepted" : `the agent's result did not fit: ${misfit}`));
          text = correctionPrompt(misfit);
        }
      }),
    );
    const clock = Effect.sleep(limit).pipe(
      Effect.andThen(Effect.sync(() => (reason = "timeout"))),
      Effect.andThen(Effect.fail(new Error(`timed out after ${limit}`))),
    );
    return Effect.raceFirst(work, clock);
  });
