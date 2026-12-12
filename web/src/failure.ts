// Why a step failed (#380): the error and where its last output lines come from, for each step kind, so the Inspector can
// put the cause first. Pure: the Inspector fetches a transcript or a subflow run only when the failed step is opened.
import { isLaunchStep, isPermissionStep, type Flow, type FlowNode } from "../../src/model/flow.ts";
import type { RunStep, RunView } from "../../src/model/run.ts";
import type { Entry } from "./transcript.ts";

/** How many of a failed step's last output lines show without opening anything. */
export const TAIL_LINES = 12;

/**
 * Where a failed step's log is: its own output (a command), its transcript (an agent, fetched on open), its subflow run
 * (fetched on open), or none (a condition keeps no output).
 */
export type FailureLog = { kind: "output"; text: string } | { kind: "transcript" } | { kind: "child"; runId: string | null } | { kind: "none"; note: string };

export type Failure = { error: string; log: FailureLog };

/** The last `n` non-blank-ended lines of a log, and whether earlier lines were left out. */
export function lastLines(text: string, n = TAIL_LINES): { text: string; cut: boolean } {
  const lines = text.replace(/\s+$/, "").split("\n");
  if (lines.length === 1 && !lines[0]) return { text: "", cut: false };
  return { text: lines.slice(-n).join("\n"), cut: lines.length > n };
}

/** A transcript's entries as plain text, one line per entry, for its last lines and its full log. */
export const transcriptText = (entries: Entry[]) => entries.map((e) => `${e.who === "note" ? "" : `${e.who}: `}${e.text.trim()}`).join("\n");

/**
 * An error as the runner journals it, `Cause([Fail(Error: <message>)])`, as its message alone; a cause with several
 * reasons as their messages joined with "; "; any other text as it is.
 */
export function cleanError(text: string): string {
  const inner = /^Cause\(\[([\s\S]*)\]\)$/.exec(text)?.[1];
  if (inner === undefined) return text;
  const reasons = inner.split(/\), (?=(?:Fail|Die|Interrupt)\()/);
  const messages = reasons.map((r, i) => {
    const m = /^(?:Fail|Die|Interrupt)\((?:Error: )?([\s\S]*)$/.exec(r);
    if (!m) return undefined;
    // Every reason but the last lost its closing parenthesis to the split.
    return i === reasons.length - 1 ? m[1].replace(/\)$/, "") : m[1];
  });
  return messages.every((m) => m !== undefined) ? messages.join("; ") : text;
}

const RUN_STOPPED: RunView["run"]["status"][] = ["paused", "stopped", "cancelled"];

/**
 * Why step `step` of node `node` failed, or null when it did not. `last` says whether it is the last step the run journaled,
 * so a run that stopped there counts it as the failure. A command's non-zero exit counts only when the flow does not
 * handle it: no edge leaves its fail exit, or the run stopped at it. `caughtError` is the error of an agent attempt the run
 * caught into the failed exit (#74), which its `<attempt>/outcome` step journals; see caughtErrorOf. Earlier attempts a retry
 * replaced, and permission and bookkeeping rows, are the caller's to skip.
 */
export function stepFailure(
  flow: Flow,
  node: FlowNode,
  step: RunStep,
  run: Pick<RunView["run"], "status">,
  last: boolean,
  childRunId: string | null = null,
  caughtError: string | null = null,
): Failure | null {
  const r = step.result as any;
  const stoppedHere = last && RUN_STOPPED.includes(run.status);
  switch (node.kind) {
    case "command": {
      if (step.status === "failed") return { error: step.detail ? cleanError(step.detail) : "The command failed before it gave an exit code.", log: { kind: "none", note: "The command left no output." } };
      if (typeof r?.code !== "number" || r.code === 0) return null;
      const handled = flow.edges.some((e) => e.from === node.id && e.exit === "fail");
      if (handled && !stoppedHere) return null;
      return { error: `Exit code ${r.code}`, log: { kind: "output", text: typeof r.output === "string" ? r.output : "" } };
    }
    case "condition":
      if (step.status !== "failed") return null;
      return { error: step.detail ? cleanError(step.detail) : "no error was given", log: { kind: "none", note: "A condition keeps no output; the error above is all it recorded." } };
    case "agent":
      if (step.status !== "failed" && caughtError == null) return null;
      return { error: step.detail ? cleanError(step.detail) : caughtError ? cleanError(caughtError) : "no error was given", log: { kind: "transcript" } };
    case "subflow": {
      const outcome = typeof r?.outcome === "string" ? r.outcome : undefined;
      if (step.status !== "failed" && (!outcome || outcome === "completed")) return null;
      const reason = typeof r?.reason === "string" && r.reason ? r.reason : step.detail;
      return { error: `The subflow ${outcome ?? "failed"}${reason ? `: ${cleanError(reason)}` : ""}`, log: { kind: "child", runId: childRunId } };
    }
    default:
      return null;
  }
}

/** Whether a journaled row is a node's own step: not a permission question or T3's launch and retry bookkeeping, which never get a failure block. */
export const isOwnStep = (name: string) => !isLaunchStep(name) && !isPermissionStep(name);

const ownSteps = (steps: RunStep[]) => steps.filter((s) => !isLaunchStep(s.name));

/** The last step a run journaled, T3's launch and retry bookkeeping skipped: where a run that stopped, stopped (`last` of stepFailure). */
export const lastStep = (steps: RunStep[]): RunStep | undefined => ownSteps(steps).at(-1);

/** The step a subflow run failed at: the last failed step, else the last one it journaled; T3's launch and retry bookkeeping are skipped. */
export function failingStep(steps: RunStep[]): RunStep | undefined {
  return ownSteps(steps).findLast((s) => s.status === "failed") ?? lastStep(steps);
}

/** The error an `<attempt>/outcome` step journaled for attempt `stepName` when the run caught its failure into the failed exit (#74); null when there is none. */
export function caughtErrorOf(steps: RunStep[], stepName: string): string | null {
  const outcome = steps.find((s) => s.name === `${stepName}/outcome` && s.status === "completed");
  const r = outcome?.result as { ok?: boolean; error?: unknown } | null | undefined;
  return r?.ok === false ? (typeof r.error === "string" && r.error ? r.error : "no error was given") : null;
}

/**
 * The subflow run one visit of a subflow step started: the child the run lists under that step's own name, or under
 * T3's launch step `<step>/start`. Null when it lists none, never another visit's run.
 */
export function childRunOf(children: RunView["children"], stepName: string): string | null {
  return children.find((c) => c.step === stepName || c.step === `${stepName}/start`)?.runId ?? null;
}

/** A step's output as text, for a subflow's failing step: a command's output, an agent's message, else its error. */
export function stepOutput(step: RunStep): string {
  const r = step.result as any;
  if (typeof r?.output === "string") return typeof r.code === "number" ? `exit code ${r.code}\n${r.output}` : r.output;
  if (typeof r?.value?.message === "string") return r.value.message;
  if (typeof r?.reason === "string") return cleanError(r.reason);
  if (typeof r === "string") return r;
  return step.detail ? cleanError(step.detail) : "";
}
