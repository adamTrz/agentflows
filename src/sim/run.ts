import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import type { Flow } from "../model/flow.ts";
import { permissionDetails } from "../model/permission.ts";
import type { RunDetail } from "../model/run.ts";
import type { AgentBackend, RuntimeMode } from "../runner/agent.ts";
import { readRun } from "../runner/host.ts";
import { prepareRun, spawnRunner, type Handoff } from "../runner/runner.ts";

export type SimScript = {
  /** Per agent node id: one entry per attempt (a step without retries has one attempt per visit); the last entry repeats. With `fail`, `exit` and `message` are unused. */
  agents: Record<string, { exit: string; message: string; delayMs?: number; rejected?: unknown[]; fail?: string; permissions?: SimPermission[] }[]>;
  /** Per command node id: canned results instead of running the command. */
  commands?: Record<string, { code: number; output: string }[]>;
};

/**
 * A permission request the simulated agent makes on its first prompt, before it answers: the tool call's title, its ACP
 * tool kind and its input, as a real agent's request carries them. It goes through the step's runtime mode like a real
 * one: asked as a question on `approval-required`, approved by the runner on the other modes. A denial changes nothing.
 */
export type SimPermission = { title: string; toolKind?: string; input?: unknown; locations?: string[] };

/**
 * Agents answer from the script after their delay, which applies to every prompt. `permissions` are asked first, in order. `rejected` lists what the first
 * prompts submit instead of the answer (null submits nothing), so a script can exercise the runner's correction loop.
 * `fail` makes that visit's turn fail with the given error, as a crashed or broken agent would (#74).
 */
export function simBackend(script: SimScript): AgentBackend {
  // Counted per script, not per run, so a subflow's second run gets the next answer.
  const visits = new Map<string, number>();
  return {
    id: "sim",
    open: async ({ runId, step, nodeId, continueThread, onUpdate, permission }) => {
      const visit = (visits.get(nodeId) ?? 0) + 1;
      visits.set(nodeId, visit);
      const answers = script.agents[nodeId];
      if (!answers?.length) throw new Error(`sim script has no answer for agent "${nodeId}"`);
      const answer = answers[Math.min(visit, answers.length) - 1];
      const submits = [...(answer.rejected ?? []), { exit: answer.exit, message: answer.message }];
      let turn = 0;
      let asked = false;
      return {
        id: continueThread ?? `sim-thread-${runId}-${step}`,
        prompt: async (_text, signal) => {
          // Once per visit, even when this prompt is cancelled and the runner prompts again.
          const asking = asked ? [] : (answer.permissions ?? []);
          asked = true;
          for (const p of asking) {
            const text = p.input === undefined ? "" : JSON.stringify(p.input, null, 2);
            const toolCall = { title: p.title, kind: p.toolKind, rawInput: p.input, ...(p.locations ? { locations: p.locations.map((path) => ({ path })) } : {}) };
            onUpdate({ kind: "permission_requested", toolCall, options: ["allow_once", "allow_always", "reject_once"].map((kind) => ({ kind, optionId: kind, name: kind })) });
            await permission({ title: p.title, text, ...(p.toolKind ? { toolKind: p.toolKind } : {}), details: permissionDetails(toolCall, ["allow_once", "allow_always", "reject_once"]) }, signal);
          }
          await sleep(answer.delayMs ?? 1200, undefined, { signal });
          if (answer.fail !== undefined) throw new Error(answer.fail);
          const output = submits[Math.min(turn++, submits.length - 1)];
          onUpdate({ kind: "submitted", output });
          return { stopReason: "end_turn", output: output ?? undefined, reply: answer.message };
        },
        close: async () => {},
      };
    },
  };
}

/** The backend of a run whose agents answer from its sim.json. */
export const simOf = (runsDir: string, runId: string) => simBackend(JSON.parse(readFileSync(join(runsDir, runId, "sim.json"), "utf8")));

/** Compiles `flowId` (once per run), saves the script and starts a detached runner on it. */
export function startSim(flowId: string, library: Map<string, Flow>, payload: Record<string, string>, script: SimScript, runsDir: string, runId: string, runtimeMode?: RuntimeMode, handoff: Handoff = {}) {
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload, runtimeMode, undefined, handoff);
  writeFileSync(join(runsDir, runId, "sim.json"), JSON.stringify(script));
  return spawnRunner(runsDir, runId);
}

/** Runs `flowId` on the runner with the sim backend and waits for the runner to exit. */
export async function simulate(
  flowId: string,
  library: Map<string, Flow>,
  payload: Record<string, string>,
  script: SimScript,
  runsDir: string,
  runId = `sim-${Date.now().toString(36)}`,
  runtimeMode?: RuntimeMode,
): Promise<RunDetail> {
  const child = startSim(flowId, library, payload, script, runsDir, runId, runtimeMode);
  child.ref();
  await once(child, "exit");
  const detail = readRun(join(runsDir, runId));
  if (!detail) throw new Error(`runner did not start ${runId}: ${readFileSync(join(runsDir, runId, "runner.log"), "utf8").slice(-2000)}`);
  return detail;
}
