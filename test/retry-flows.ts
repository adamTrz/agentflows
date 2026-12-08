// Shared by the retry tests (#74, #200): a one-agent flow with retries, run in the sim backend.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentNode, Flow, FlowNode } from "../src/model/flow.ts";
import type { RunDetail, RunStep } from "../src/model/run.ts";
import { simulate, type SimScript } from "../src/sim/run.ts";

const project = mkdtempSync(join(tmpdir(), "t3f-retry-project-"));

export const agentNode = (extra: Partial<AgentNode> = {}): AgentNode => ({ id: "try", kind: "agent", name: "Try", prompt: "Do it.", exits: [{ id: "done", name: "Done" }], ...extra });
const ends: FlowNode[] = [
  { id: "ok", kind: "end", name: "OK" },
  { id: "gave-up", kind: "end", name: "Gave up" },
];

export function flowOf(node: FlowNode, edges: Flow["edges"]): Flow {
  // Only the endings something wires to, so every node is reachable.
  const wired = ends.filter((end) => edges.some((e) => e.to === end.id));
  return { format: "agentflows/v1", id: "retry-test", name: "Retry test", version: 1, inputs: [], project, start: [node.id], nodes: [node, ...wired], edges };
}
export const toOk = { from: "try", exit: "done", to: "ok" };
export const toGaveUp = { from: "try", exit: "failed", to: "gave-up" };

export const run = (flow: Flow, script: SimScript, runsDir: string, runId: string) => simulate(flow.id, new Map([[flow.id, flow]]), {}, script, runsDir, runId);
export const stepsOf = (detail: RunDetail, node: string) => detail.steps.filter((s) => s.name === node || s.name.startsWith(`${node}/`));
export const byName = (detail: RunDetail) => new Map(detail.steps.map((s) => [s.name, s] as const));
export const fail = (error: string, delayMs = 5) => ({ exit: "done", message: "", fail: error, delayMs });
export const done = (message: string, delayMs = 5) => ({ exit: "done", message, delayMs });
/** A journaled step, for tests that build a run's steps by hand. */
export const step = (name: string, status: RunStep["status"], kind: RunStep["kind"] = "agent", result: unknown = null): RunStep =>
  ({ name, kind, status, attempts: 1, detail: null, threadId: null, result, startedAt: "2026-12-08T00:00:00Z", endedAt: null }) as RunStep;
