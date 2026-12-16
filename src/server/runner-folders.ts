// Runs on the Flows runner, each a folder in the runs folder: simulated ones (sim-runs.ts) and ones on real agents,
// whose start.json records their agents (agent-runs.ts).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { answerQuestion, readRun } from "../runner/host.ts";
import { cancelRun, type Start } from "../runner/runner.ts";
import type { RunAdapter } from "./run-source.ts";

/** The top-level run a run folder belongs to: a child run's folder is `<parentRunId>.<step>`, so a top-level id has no dot. */
export const topRunOf = (runId: string) => runId.split(".")[0];

/** A run's start.json, or null before it is written; a run started before start.json existed has none. */
export function startOf(runsDir: string, runId: string): Start | null {
  try {
    return JSON.parse(readFileSync(join(runsDir, topRunOf(runId), "start.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Whether a run is on real agents: the test `runRecorded` (src/runner/agents.ts) uses to pick the backend. */
export const isAgentsStart = (start: Start) => !!(start.agents && start.models);

/** The runner runs of one kind, sim or real agents. */
export function runnerFolders(runsDir: string, source: "sim" | "runner"): RunAdapter {
  // A run's kind never changes once its start.json is written.
  const kinds = new Map<string, "sim" | "runner">();
  const kindOf = (runId: string) => {
    const top = topRunOf(runId);
    const known = kinds.get(top);
    if (known) return known;
    const start = startOf(runsDir, top);
    const kind = start && isAgentsStart(start) ? "runner" : "sim";
    if (start) kinds.set(top, kind);
    return kind;
  };
  const has = (runId: string) => /^[^./\\][^/\\]*$/.test(runId) && existsSync(join(runsDir, runId, "run.json")) && kindOf(runId) === source;
  return {
    source,
    poll: { watch: 1000, canvas: 400 },
    has,
    list: async () => {
      const folders = readdirSync(runsDir).filter(has);
      return {
        runs: folders
          .filter((d) => !d.includes("."))
          .map((d) => readRun(join(runsDir, d))!.run)
          .map((run) => ({ run, input: run.input ?? undefined })),
        childEnded: new Set(),
        // A child run's question leaves its parent `running`, so the list would not say the run needs you (#480).
        childWaiting: new Set(folders.filter((d) => d.includes(".") && readRun(join(runsDir, d))?.run.status === "waiting").map(topRunOf)),
      };
    },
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
