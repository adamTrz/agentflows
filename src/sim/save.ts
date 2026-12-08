// Turns a finished run's agent answers into a sim script, so a real run can be replayed for free (#73).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nodeIdOfStep } from "../model/flow.ts";
import { isOpenRun, type RunStep } from "../model/run.ts";
import { readRun } from "../runner/host.ts";
import { flowIdOf } from "../server/server.ts";
import type { SimScript } from "./run.ts";

type Answer = { exit: string; message: string };
const answerOf = (step: RunStep): Answer | null => {
  const value = (step.result as { value?: { exit?: unknown; message?: unknown } } | null)?.value;
  return typeof value?.exit === "string" ? { exit: value.exit, message: typeof value.message === "string" ? value.message : "" } : null;
};

/**
 * The sim script that replays run `runId`: each agent node's answers in the order its steps started, child runs
 * (folders `<runId>.<step>`) included, since the sim backend counts a node's visits across a run and its subflows.
 * Throws when the run is missing or not finished, or a cancelled run, whose ending a replay can't reach.
 */
export function simFromRun(runsDir: string, runId: string): { flowId: string; script: SimScript; skipped: string[] } {
  const top = readRun(join(runsDir, runId));
  if (!top) throw new Error(`no run "${runId}" in ${runsDir}`);
  const { status } = top.run;
  if (isOpenRun(status)) throw new Error(`run ${runId} is ${status}; save it once it has finished`);
  if (status === "cancelled") throw new Error(`run ${runId} was cancelled, so a replay can't reach its ending`);
  const runs = readdirSync(runsDir)
    .filter((name) => name.startsWith(`${runId}.`))
    .map((name) => readRun(join(runsDir, name)))
    .filter((d) => d !== undefined);
  const steps = [top, ...runs]
    .flatMap((d) => d.steps.map((s) => ({ ...s, run: d.run.runId })))
    .filter((s) => s.kind === "agent")
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const agents: SimScript["agents"] = {};
  const skipped: string[] = [];
  for (const step of steps) {
    const answer = step.status === "completed" ? answerOf(step) : null;
    if (!answer) {
      skipped.push(`${step.run}/${step.name} (${step.status})`);
      continue;
    }
    (agents[nodeIdOfStep(step.name)] ??= []).push(answer);
  }
  return { flowId: flowIdOf(top.run.workflow), script: { agents }, skipped };
}

/** Writes `script` to `file`, refusing to replace an existing file unless `force`. */
export function writeSimScript(file: string, script: SimScript, force: boolean) {
  if (existsSync(file) && !force) throw new Error(`${file} exists; pass --force to replace it`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(script, null, 2) + "\n");
}
