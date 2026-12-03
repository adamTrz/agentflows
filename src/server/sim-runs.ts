// Run-source adapter for runs on the Flows runner: each run is a folder in the runs folder. Simulated runs are served
// as source "sim"; runs on real agents (their start.json records agents) as "runner", by agent-runs.ts.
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

/** The runner runs of one kind, sim or real agents. */
export function runnerFolders(runsDir: string, source: "sim" | "runner"): RunAdapter {
  // A run's kind never changes once its start.json is written.
  const kinds = new Map<string, "sim" | "runner">();
  const kindOf = (runId: string) => {
    const top = topRunOf(runId);
    const known = kinds.get(top);
    if (known) return known;
    const start = startOf(runsDir, top);
    const kind = start?.models ? "runner" : "sim";
    if (start) kinds.set(top, kind);
    return kind;
  };
  const has = (runId: string) => /^[^./\\][^/\\]*$/.test(runId) && existsSync(join(runsDir, runId, "run.json")) && kindOf(runId) === source;
  return {
    source,
    poll: { watch: 1000, canvas: 400 },
    has,
    list: async () => ({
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

export function simRuns(runsDir: string): RunAdapter {
  const folders = runnerFolders(runsDir, "sim");
  return {
    ...folders,
    list: async () => {
      const listed = await folders.list();
      return { ...listed, runs: listed.runs.map((r) => ({ ...r, agents: ["sim"] })) };
    },
    detail: async (runId) => ({ ...(await folders.detail(runId)), agents: ["sim"] }),
  };
}
