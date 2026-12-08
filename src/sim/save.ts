// Turns a finished run's agent answers into a sim script, so a real run can be replayed for free (#73).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { flowIdOf } from "../compiler/compile.ts";
import { nodeIdOfStep, outcomeOf } from "../model/flow.ts";
import { isOpenRun, type RunStep } from "../model/run.ts";
import { readRun } from "../runner/host.ts";
import type { SimScript } from "./run.ts";

type Answer = SimScript["agents"][string][number];
const answerOf = (step: RunStep): Answer | null => {
  const value = (step.result as { value?: { exit?: unknown; message?: unknown } } | null)?.value;
  return typeof value?.exit === "string" ? { exit: value.exit, message: typeof value.message === "string" ? value.message : "" } : null;
};

/** A failed attempt that the run retried or took the failed exit after: the sim fails it with the same error (#200). */
const failOf = (error: string): Answer => ({ fail: error, exit: "", message: "" });

/**
 * The sim script that replays run `runId`: each agent node's answers in the order its steps started, child runs
 * included, since the sim backend counts a node's visits across a run and its subflows. An attempt that failed and was
 * retried, or took the failed exit, becomes a `fail` answer, so the replay takes the same retries (#200). With no failed
 * exit wired, the last attempt runs bare: if it failed, the run paused, and the resume ran that step again under the
 * same name, so it is saved as the answer it finished with and the replay takes the same retries without pausing.
 * Throws when the run is missing, not finished, cancelled, or has an agent step with no answer: a replay can't reach
 * those endings. Also
 * throws when two visits of one node started in the same millisecond (parallel branches), since their order is unknown.
 */
export function simFromRun(runsDir: string, runId: string): { flowId: string; script: SimScript } {
  const top = readRun(join(runsDir, runId));
  if (!top) throw new Error(`no run "${runId}" in ${runsDir}`);
  const { status } = top.run;
  if (isOpenRun(status)) throw new Error(`run ${runId} is ${status}; save it once it has finished`);
  if (status === "cancelled") throw new Error(`run ${runId} was cancelled, so a replay can't reach its ending`);
  // A child run's folder is `<parentRunId>.<step>`; its parentRunId confirms it belongs to this run.
  const candidates = readdirSync(runsDir)
    .filter((name) => name.startsWith(`${runId}.`))
    .map((name) => readRun(join(runsDir, name)))
    .filter((d) => d !== undefined)
    .sort((a, b) => a.run.runId.length - b.run.runId.length);
  const family = [top];
  for (const d of candidates) if (family.some((f) => f.run.runId === d.run.parentRunId)) family.push(d);
  const all = family.flatMap((d) => d.steps.map((s) => ({ ...s, run: d.run.runId })));
  // `<run>/<attempt>` -> the error its `<attempt>/outcome` step journaled, for each attempt that failed without pausing the run.
  const errorOfAttempt = new Map<string, string>();
  for (const s of all) {
    const outcome = outcomeOf(s);
    if (!outcome?.failed) continue;
    const error = (s.result as { error?: unknown }).error;
    errorOfAttempt.set(`${s.run}/${outcome.attempt}`, typeof error === "string" ? error : "");
  }
  const steps = all
    .filter((s) => s.kind === "agent")
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((s) => {
      const error = s.status === "failed" ? errorOfAttempt.get(`${s.run}/${s.name}`) : undefined;
      return { ...s, answer: error !== undefined ? failOf(error) : s.status === "completed" ? answerOf(s) : null };
    });
  const unanswered = steps.filter((s) => !s.answer).map((s) => `${s.run}/${s.name} (${s.status})`);
  if (unanswered.length) throw new Error(`run ${runId} has agent steps with no answer to replay, so a replay can't reach its ending: ${unanswered.join(", ")}`);
  const visits = new Map<string, typeof steps>();
  for (const step of steps) visits.set(nodeIdOfStep(step.name), [...(visits.get(nodeIdOfStep(step.name)) ?? []), step]);
  const ties = [...visits.values()].flatMap((v) => v.filter((s, i) => i > 0 && s.startedAt === v[i - 1].startedAt));
  if (ties.length) throw new Error(`run ${runId} visited a node twice in the same millisecond, so the order to replay its answers is unknown: ${ties.map((s) => `${s.run}/${s.name}`).join(", ")}`);
  const agents: SimScript["agents"] = {};
  for (const [node, v] of visits) agents[node] = v.flatMap((s) => (s.answer ? [s.answer] : []));
  return { flowId: flowIdOf(top.run.workflow), script: { agents } };
}

/** Writes `script` to `file`, refusing to replace an existing file unless `force`. */
export function writeSimScript(file: string, script: SimScript, force: boolean) {
  if (existsSync(file) && !force) throw new Error(`${file} exists; pass --force to replace it`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(script, null, 2) + "\n");
}
