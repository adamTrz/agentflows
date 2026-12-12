// Why a step failed (#380): the error and where its last output lines come from, for each step kind, so the Inspector can
// put the cause first. Pure: the Inspector fetches a transcript or a subflow run only when the failed step is opened.
import { isLaunchStep, type Flow, type FlowNode } from "../../src/model/flow.ts";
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

/** An error as the runner journals it, `Cause([Fail(Error: <message>)])`, as its message alone; any other text as it is. */
export const cleanError = (text: string) => text.replace(/^Cause\(\[(?:Fail|Die)\((?:Error: )?([\s\S]*)\)\]\)$/, "$1");

const RUN_STOPPED: RunView["run"]["status"][] = ["paused", "stopped", "cancelled"];

/**
 * Why step `step` of node `node` failed, or null when it did not. `last` says whether it is the last step the run journaled,
 * so a run that stopped there counts it as the failure. A command's non-zero exit counts only when the flow does not
 * handle it: no edge leaves its fail exit, or the run stopped at it. Earlier attempts a retry replaced are the caller's to skip.
 */
export function stepFailure(flow: Flow, node: FlowNode, step: RunStep, run: Pick<RunView["run"], "status">, last: boolean, childRunId: string | null = null): Failure | null {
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
      if (step.status !== "failed") return null;
      return { error: step.detail ? cleanError(step.detail) : "no error was given", log: { kind: "transcript" } };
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

/** The step a subflow run failed at: the last failed step, else the last one it journaled; T3's launch and retry bookkeeping are skipped. */
export function failingStep(steps: RunStep[]): RunStep | undefined {
  const own = steps.filter((s) => !isLaunchStep(s.name));
  return own.findLast((s) => s.status === "failed") ?? own.at(-1);
}

/** A step's output as text, for a subflow's failing step: a command's output, an agent's message, else its error. */
export function stepOutput(step: RunStep): string {
  const r = step.result as any;
  if (typeof r?.output === "string") return `exit code ${r.code}\n${r.output}`;
  if (typeof r?.value?.message === "string") return r.value.message;
  if (typeof r?.reason === "string") return cleanError(r.reason);
  if (typeof r === "string") return r;
  return step.detail ? cleanError(step.detail) : "";
}
