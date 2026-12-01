import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import type { Flow } from "../model/flow.ts";
import { loadWorkflowFile, runDefinition, type SimScript } from "../runner/runner.ts";

/**
 * Compiles `flowId` for the runner and runs it to the end, in this process. A run that already has a
 * workflow.ts is resumed from that snapshot, so an edited flow cannot change an open run.
 */
export async function simulate(flowId: string, library: Map<string, Flow>, payload: Record<string, string>, script: SimScript, runsDir: string, runId = `sim-${Date.now().toString(36)}`, opts: { slots?: number } = {}) {
  const dir = join(runsDir, runId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "workflow.ts");
  if (!existsSync(file)) writeFileSync(file, compileFlow(flowId, library, "runner").source);
  const defs = await loadWorkflowFile(file);
  const root = defs.find((d) => d.name === workflowName(flowId));
  if (!root) throw new Error(`generated file did not register ${workflowName(flowId)}`);
  return runDefinition(root, payload, { runId, runsDir, script, ...opts });
}
