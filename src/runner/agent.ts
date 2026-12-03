// The runner's agent seam (spec D-v2-4): a backend opens a session, prompts it, reports updates and closes it.
// The correction loop and the step timeout live here once, for every backend.
import { Duration, Effect, Option } from "effect";

/** Something the session reports while it works: transcript text, tool calls, usage, permission requests. */
export type SessionUpdate = { kind: string } & Record<string, unknown>;

/** Why a backend's signal aborted, as `signal.reason`: the run was cancelled, or the step ran out of time. */
export type AbortReason = "cancel" | "timeout";

export type OpenSession = {
  runId: string;
  step: string;
  nodeId: string;
  /** Another step's session to continue, for a node with `continueThreadOf`. Resuming a crashed step's own session is #36. */
  continueThread?: string;
  /** The step's agent options as the walker gave them: project, model, workspace, modes. */
  options: Record<string, unknown>;
  /** JSON Schema of the result the step accepts, for the backend's submit tool. Absent when the step takes the reply text. */
  outputSchema?: object;
  /** Receives updates from the moment the session starts opening, so a replayed history is kept too. */
  onUpdate: (update: SessionUpdate) => void;
};

export type AgentSession = {
  id: string;
  /** One turn. `output` is the last result the agent submitted during it, `reply` its final text. */
  prompt(text: string, signal: AbortSignal): Promise<{ stopReason: string; output?: unknown; reply?: string }>;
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
  on: { opened: (sessionId: string) => void; update: (update: SessionUpdate) => void },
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
        for (let correction = 0; ; correction++) {
          update({ kind: "prompt", text });
          const turn = yield* withReason((signal) => session.prompt(text, signal));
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
