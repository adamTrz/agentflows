// The runner's agent seam (spec D-v2-4): a backend opens a session, prompts it, reports updates and closes it.
// The correction loop lives here once, for every backend.
import { Effect } from "effect";

/** Something the session reports while it works: transcript text, tool calls, usage, permission requests. */
export type SessionUpdate = { kind: string } & Record<string, unknown>;

export type OpenSession = {
  runId: string;
  step: string;
  nodeId: string;
  /** The session to continue, for a node with `continueThreadOf`. */
  resume?: string;
  /** The step's agent options as the walker gave them: project, model, workspace, modes. */
  options: Record<string, unknown>;
  /** JSON Schema of the result the step accepts, for the backend's submit tool. */
  outputSchema?: object;
};

export type AgentSession = {
  id: string;
  /** One turn. `output` is the last result the agent submitted during it; the signal aborts on cancel or timeout. */
  prompt(text: string, signal: AbortSignal): Promise<{ stopReason: string; output?: unknown }>;
  onUpdate(f: (update: SessionUpdate) => void): void;
  close(): Promise<void>;
};

export type AgentBackend = {
  id: string;
  /** The signal aborts when the step is cancelled or times out while the session is still opening. */
  open(o: OpenSession, signal: AbortSignal): Promise<AgentSession>;
};

/** Decodes a submitted result: the value, or why it does not fit. */
export type DecodeOutput = (output: unknown) => { ok: true; value: unknown } | { ok: false; misfit: string };

const CORRECTIONS = 2;

// Worded as T3's correction prompts, with Flows' tool name.
const correctionPrompt = (misfit: string | undefined) =>
  misfit === undefined
    ? "Your turn ended without an accepted result. Do not redo the work: call `submit_output` now with the result of what you did."
    : `The result you submitted does not fit: ${misfit}\nDo not redo the work: call \`submit_output\` again with a corrected result.`;

/**
 * Opens a session, prompts the brief, and asks again up to twice until a submitted result decodes.
 * A result that decodes completes the step however the turn ended. Closes the session on every outcome.
 */
export const runSession = (
  backend: AgentBackend,
  open: OpenSession,
  brief: string,
  decode: DecodeOutput,
  on: { opened: (sessionId: string) => void; update: (update: SessionUpdate) => void },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const session = yield* Effect.acquireRelease(
        Effect.interruptible(Effect.tryPromise({ try: (signal) => backend.open(open, signal), catch: (e) => e })),
        (s) => Effect.promise(() => s.close().catch(() => {})),
      );
      session.onUpdate(on.update);
      on.opened(session.id);
      let text = brief;
      for (let correction = 0; ; correction++) {
        on.update({ kind: "prompt", text });
        const turn = yield* Effect.tryPromise({ try: (signal) => session.prompt(text, signal), catch: (e) => e });
        let misfit: string | undefined;
        if (turn.output !== undefined) {
          const decoded = decode(turn.output);
          if (decoded.ok) return { value: decoded.value, thread: session.id };
          misfit = decoded.misfit;
        }
        if (turn.stopReason !== "end_turn") return yield* Effect.fail(new Error(`the agent's turn was cut short: ${turn.stopReason}`));
        if (correction >= CORRECTIONS)
          return yield* Effect.fail(new Error(misfit === undefined ? "the agent did not return a result: its turn ended with none accepted" : `the agent's result did not fit: ${misfit}`));
        text = correctionPrompt(misfit);
      }
    }),
  );
