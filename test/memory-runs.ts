// An in-memory run-source adapter: route tests start the server on it instead of the runner or T3.
import type { RunDetail, RunSource, RunStep } from "../src/model/run.ts";
import type { AdapterDetail, RunAdapter } from "../src/server/run-source.ts";

export type MemoryRun = AdapterDetail;

export function memoryRuns(source: RunSource, runs: MemoryRun[], childEnded: string[] = []) {
  const answers: { runId: string; step: string; choice: string; reason?: string }[] = [];
  const cancels: { runId: string; reason: string }[] = [];
  const find = (runId: string) => runs.find((r) => r.run.runId === runId);
  const adapter: RunAdapter = {
    source,
    poll: { watch: 50, canvas: 50 },
    has: (runId) => !!find(runId),
    list: async () => ({
      runs: runs.filter((r) => !r.run.parentRunId).map((r) => ({ run: r.run, input: r.run.input ?? undefined })),
      childEnded: new Set(childEnded),
    }),
    detail: async (runId) => structuredClone(find(runId)!),
    answer: async (runId, step, value) => void answers.push({ runId, step, ...value }),
    cancel: async (runId, reason) => void cancels.push({ runId, reason }),
  };
  return { adapter, answers, cancels };
}

/** A run record with sensible defaults. */
export function memoryRun(run: Partial<RunDetail["run"]> & { runId: string }, steps: Partial<RunStep>[] = [], children: MemoryRun["children"] = []): MemoryRun {
  return {
    run: {
      workflow: "flow-investigate-and-decide",
      version: 1,
      title: "Investigate and decide",
      status: "running",
      detail: null,
      result: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      endedAt: null,
      ...run,
    },
    steps: steps.map((s) => ({ name: "step", kind: "step", status: "completed", attempts: 1, detail: null, threadId: null, result: null, startedAt: "2026-12-01T10:00:00.000Z", endedAt: null, ...s })),
    children,
  };
}
