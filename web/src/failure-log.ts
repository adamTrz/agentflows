// Reading a failed step's log for "Why it failed" (#380): an agent's transcript or a subflow's failing step, fetched when
// the step is opened and kept per finished attempt. Free of React and of api.ts, so `node --test` can load it.
import type { RunStep, RunView } from "../../src/model/run.ts";
import type { api } from "./api.ts";
import { failingStep, stepOutput, transcriptText } from "./failure.ts";
import { shown, type ShownError } from "./request-error.ts";
import { transcriptEntries } from "./transcript.ts";

export type FailureLogText = { text: string; from: string | null; note: string | null; error?: ShownError };

/** The two reads a failed step's log needs; the Inspector passes `api`. */
export type LogReads = Pick<typeof api, "run" | "transcript">;

/** A read that failed in any way, as the error note "Why it failed" shows. */
const failed = (e: unknown): FailureLogText => ({ text: "", from: null, note: null, error: shown(e) });

/**
 * A failed step's log, read through `reads`. It always resolves: a failed fetch, or a throw while reading what came back
 * (or while starting the read), becomes an error note, so "Reading the log…" never stays up (#414).
 */
export function readFailureLog(kind: "transcript" | "child", detail: RunView, step: RunStep, childRunId: string | null, reads: LogReads): Promise<FailureLogText> {
  return Promise.resolve()
    .then(() => readLog(kind, detail, step, childRunId, reads))
    .catch(failed);
}

function readLog(kind: "transcript" | "child", detail: RunView, step: RunStep, childRunId: string | null, reads: LogReads): Promise<FailureLogText> {
  const runId = detail.run.runId;
  const t3 = detail.source === "t3";
  if (kind === "transcript") {
    if (detail.source === "sim") return Promise.resolve({ text: "", from: null, note: "A simulated run keeps no agent log." });
    return reads.transcript(runId, step.name).then((t) => {
      const text = transcriptText(transcriptEntries(t.lines));
      return { text, from: t3 ? "T3 thread" : "transcript", note: text ? null : t3 ? "T3 kept no messages for this step." : "The agent's session journaled nothing." };
    });
  }
  if (!childRunId) return Promise.resolve({ text: "", from: null, note: "The subflow run could not be found." });
  return reads.run(childRunId).then(async (child): Promise<FailureLogText> => {
    const at = failingStep(child.steps);
    if (!at) return { text: "", from: null, note: "The subflow run journaled no steps." };
    const out = stepOutput(at);
    const from = `subflow step ${at.name} (${at.status})`;
    // An agent step the subflow failed at: its transcript's last lines, where the engine keeps one.
    if (at.kind !== "agent" || child.source === "sim") return { text: out, from, note: null };
    const text = await reads.transcript(childRunId, at.name).then((t) => transcriptText(transcriptEntries(t.lines)), () => "");
    return text ? { text: `${out}\n\n${text}`, from: `${from} and its ${child.source === "t3" ? "T3 thread" : "transcript"}`, note: null } : { text: out, from, note: null };
  });
}

/** A failed step's fetched log, read once per finished step attempt: a re-render or a remount reads it from here, so a live canvas never runs `t3 thread show` again. */
const failureLogs = new Map<string, Promise<FailureLogText>>();
const MAX_FAILURE_LOGS = 50;

/**
 * The log under `key`, from the cache or from `read`. It always resolves: a read that rejects or throws becomes an error
 * note. Only a finished attempt's log (`final`) is final; one read while the step still runs is not kept, and neither is a
 * failed read, so the next view reads it again (#414).
 */
export function cachedFailureLog(key: string, final: boolean, read: () => Promise<FailureLogText>): Promise<FailureLogText> {
  const kept = failureLogs.get(key);
  if (kept) return kept;
  const next = Promise.resolve().then(read).catch(failed);
  if (final) {
    failureLogs.set(key, next);
    if (failureLogs.size > MAX_FAILURE_LOGS) failureLogs.delete(failureLogs.keys().next().value!);
    void next.then((log) => log.error && failureLogs.get(key) === next && failureLogs.delete(key));
  }
  return next;
}
