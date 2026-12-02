import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Duration, Effect } from "effect";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import type { Flow } from "../model/flow.ts";
import type { RunDetail } from "../model/run.ts";
import { readRun, type AgentBackend } from "../runner/host.ts";
import { prepareRun, runRunner, spawnRunner } from "../runner/runner.ts";

export type SimScript = {
  /** Per agent node id: one entry per visit; the last entry repeats. */
  agents: Record<string, { exit: string; message: string; delayMs?: number }[]>;
  /** Per command node id: canned results instead of running the command. */
  commands?: Record<string, { code: number; output: string }[]>;
};

/** Agents answer from the script after their delay. */
export function simBackend(script: SimScript): AgentBackend {
  // Counted per script, not per run, so a subflow's second run gets the next answer.
  const visits = new Map<string, number>();
  return {
    agent: ({ runId, name, nodeId, options }) =>
      Effect.gen(function* () {
        const visit = (visits.get(nodeId) ?? 0) + 1;
        visits.set(nodeId, visit);
        const answers = script.agents[nodeId];
        if (!answers?.length) return yield* Effect.fail(new Error(`sim script has no answer for agent "${nodeId}"`));
        const answer = answers[Math.min(visit, answers.length) - 1];
        yield* Effect.sleep(Duration.millis(answer.delayMs ?? 1200));
        return { exit: answer.exit, message: answer.message, thread: typeof options.thread === "string" ? options.thread : `sim-thread-${runId}-${name}` };
      }),
  };
}

/** The body of `agentflows run` for a run whose agents answer from its sim.json. */
export const runSim = (runsDir: string, runId: string) =>
  runRunner(runsDir, runId, simBackend(JSON.parse(readFileSync(join(runsDir, runId, "sim.json"), "utf8"))));

/** Compiles `flowId` (once per run), saves the script and starts a detached runner on it. */
export function startSim(flowId: string, library: Map<string, Flow>, payload: Record<string, string>, script: SimScript, runsDir: string, runId: string) {
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload);
  writeFileSync(join(runsDir, runId, "sim.json"), JSON.stringify(script));
  return spawnRunner(runsDir, runId);
}

/** Runs `flowId` on the runner with the sim backend and waits for the runner to exit. */
export async function simulate(flowId: string, library: Map<string, Flow>, payload: Record<string, string>, script: SimScript, runsDir: string, runId = `sim-${Date.now().toString(36)}`): Promise<RunDetail> {
  const child = startSim(flowId, library, payload, script, runsDir, runId);
  child.ref();
  await once(child, "exit");
  const detail = readRun(join(runsDir, runId));
  if (!detail) throw new Error(`runner did not start ${runId}: ${readFileSync(join(runsDir, runId, "runner.log"), "utf8").slice(-2000)}`);
  return detail;
}
