// Run-source adapter for runs on the Flows runner (simulated agents): each run is a folder in the runs folder.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { answerQuestion, readRun } from "../runner/host.ts";
import { cancelRun } from "../runner/runner.ts";
import type { RunAdapter } from "./run-source.ts";

export function simRuns(runsDir: string): RunAdapter {
  const has = (runId: string) => existsSync(join(runsDir, runId, "run.json"));
  return {
    source: "sim",
    poll: { watch: 1000, canvas: 400 },
    has,
    list: async () => ({
      // A child run's folder is `<parentRunId>.<n>`, so a top-level run's id has no dot.
      runs: readdirSync(runsDir)
        .filter((d) => has(d) && !d.includes("."))
        .map((d) => readRun(join(runsDir, d))!.run)
        .map((run) => ({ run, input: run.input ?? undefined })),
      childEnded: new Set(),
    }),
    detail: async (runId) => {
      const detail = readRun(join(runsDir, runId))!;
      const children = readdirSync(runsDir)
        .filter((d) => d.startsWith(`${runId}.`) && !d.slice(runId.length + 1).includes("."))
        .map((d) => ({ runId: d, step: readRun(join(runsDir, d))!.run.parentStep! }));
      return { ...detail, children };
    },
    answer: async (runId, step, { choice, reason }) => answerQuestion(runsDir, runId, step, choice, reason),
    cancel: async (runId, reason) => cancelRun(runsDir, runId, reason),
  };
}
