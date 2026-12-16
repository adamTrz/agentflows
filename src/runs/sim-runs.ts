// Run-source adapter for runs on the Flows runner with simulated agents.
import type { RunAdapter } from "./run-source.ts";
import { childWaitingIn } from "./child-waiting.ts";
import { runnerFolders } from "../server/runner-folders.ts";

export function simRuns(runsDir: string): RunAdapter {
  const folders = runnerFolders(runsDir, "sim");
  return {
    ...folders,
    list: async () => {
      const listed = await folders.list();
      return { ...listed, runs: listed.runs.map((r) => ({ ...r, agents: ["sim"] })), childWaiting: childWaitingIn(runsDir, folders.has, listed.runs) };
    },
    detail: async (runId) => ({ ...(await folders.detail(runId)), agents: ["sim"] }),
  };
}
