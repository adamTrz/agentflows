// What the run page shows while its run loads, when it can't load, and where its back and cancel buttons go (#378).
import type { RunView } from "../../src/model/run.ts";

/** Why a run's stream gave no run: the server's reason, and whether it said there is no such run. */
export type RunProblem = { message: string; notFound: boolean };

export type RunPage = { kind: "loading" } | { kind: "ready" } | { kind: "problem"; title: string; message: string };

/**
 * The run page's state. A run shows once its detail is for this run and its flow is known. A detail still held from the
 * run shown before (the page stays mounted across runs) counts as none.
 */
export function runPage(runId: string, detail: Pick<RunView, "run" | "flowId"> | undefined, hasFlow: boolean, problem: RunProblem | null): RunPage {
  const mine = detail?.run.runId === runId ? detail : undefined;
  if (mine && hasFlow) return { kind: "ready" };
  if (mine) return { kind: "problem", title: "Can't show this run", message: `Its flow "${mine.flowId}" is not in the flow library any more, so there is no canvas to show it on.` };
  if (problem) return { kind: "problem", title: problem.notFound ? "Run not found" : "Can't load this run", message: problem.message };
  return { kind: "loading" };
}

/** The server said there is no such run: a 404, or a stream problem worded as the run source words it. */
export const isNotFound = (status: number | null, message: string) => status === 404 || /^No run\b/.test(message);

/**
 * Where the run page's back button goes: the parent run of a subflow run, else the flow list. Before the run has loaded,
 * the parent comes from the id: a subflow run's id is its parent's id, a dot and the Subflow step.
 */
export function runBack(runId: string, detail?: Pick<RunView, "run">): { href: string; label: string } {
  const loaded = detail?.run.runId === runId ? detail : undefined;
  const parent = loaded ? loaded.run.parentRunId : runId.includes(".") ? runId.slice(0, runId.lastIndexOf(".")) : null;
  return parent ? { href: `#/run/${parent}`, label: "Parent run" } : { href: "#/", label: "Flows" };
}

/** The top-level run a run belongs to: itself, or its parents' parent up the chain. */
export async function topRunId(runId: string, parentOf: (id: string) => Promise<string | null>): Promise<string> {
  const seen = new Set([runId]);
  let id = runId;
  for (let parent = await parentOf(id); parent && !seen.has(parent); parent = await parentOf(id)) seen.add((id = parent));
  return id;
}

/** The cancel button and its confirm: a subflow run can't be cancelled alone, so its page cancels the whole run. */
export function cancelWording(subflow: boolean): { label: string; confirm: string } {
  return subflow
    ? { label: "Cancel whole run", confirm: "Cancel the whole run? This stops the parent run and every subflow in it. Running agent steps stop and the run cannot be resumed." }
    : { label: "Cancel run", confirm: "Cancel this run? Running agent steps stop and the run cannot be resumed." };
}
