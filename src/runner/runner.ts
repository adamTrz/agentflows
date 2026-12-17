// One detached process per run. It holds runs/<runId>/lock, runs the compiled snapshot saved at start,
// and resumes from the journal when it is started again on a run that has not ended.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Effect } from "effect";
import { hashOf } from "../compiler/compile.ts";
import { isActiveRun, type Origin, type RunDetail } from "../model/run.ts";
import type { AgentBackend, RuntimeMode } from "./agent.ts";
import type { AgentsStart } from "./agents.ts";
import { alive, loadWorkflowFile, openJournal, readRun, runDefinition } from "./host.ts";
import { scopeRunEnv } from "./run-env.ts";

const CLI = new URL(`../cli${extname(import.meta.url)}`, import.meta.url).pathname;

/**
 * `runtimeMode` is the per-user default when the run started, so a resumed run keeps the policy it began with. `agent`
 * is "sim" for a simulated run; a real-agent run records its agents and each step model's resolved agent and model
 * instead, so `agentflows run` and the server's orphan restart resume it on the same backend. A run from before these
 * fields is a sim run. `brief` and `origin` are a start's hand-off brief (escaped, without its header) and where it came
 * from (#394); the run gets the brief through `payload.message`, so these two are only the record the run view shows.
 */
export type Start = { workflow: string; hash: string; payload: unknown; runtimeMode?: RuntimeMode; engine?: "runner"; agent?: string; brief?: string; origin?: Origin } & Partial<
  Omit<AgentsStart, "agent">
>;
/** A start's hand-off brief and its origin, as start.json records them. */
export type Handoff = Pick<Start, "brief" | "origin">;

export const readStart = (runsDir: string, runId: string): Start => JSON.parse(readFileSync(join(runsDir, runId, "start.json"), "utf8"));

// shortcut: liveness is by pid only, so a reused pid keeps a stale lock looking held; compare startedAt with `ps` if that happens.
export function lockHolder(dir: string): { pid: number; startedAt: string } | null {
  try {
    const lock = JSON.parse(readFileSync(join(dir, "lock"), "utf8"));
    return alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

/** Takes the run's lock, or throws when a live runner holds it; a dead runner's lock is taken over. */
function takeLock(dir: string) {
  const file = join(dir, "lock");
  const mine = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
  try {
    writeFileSync(file, mine, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const held = lockHolder(dir);
    if (held) throw new Error(`run ${dir.split("/").pop()} is held by runner pid ${held.pid} since ${held.startedAt}`);
    // shortcut: two runners taking over the same stale lock at once both run; the server starts one runner per run.
    writeFileSync(`${file}.${process.pid}`, mine);
    renameSync(`${file}.${process.pid}`, file);
  }
  return () => {
    try {
      if (readFileSync(file, "utf8") === mine) unlinkSync(file);
    } catch {}
  };
}

/** Saves the compiled flow, its hash, the default runtime mode and the backend once; a resumed run keeps what it started with. */
export function prepareRun(
  runsDir: string,
  runId: string,
  compile: () => { source: string; hash: string },
  workflow: string,
  payload: unknown,
  runtimeMode?: RuntimeMode,
  backend: Pick<Start, "agent" | "agents" | "models"> = { agent: "sim" },
  handoff: Handoff = {},
) {
  const dir = join(runsDir, runId);
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, "start.json"))) return;
  const compiled = compile();
  writeFileSync(join(dir, "workflow.ts"), compiled.source);
  // Owner only: a real-agent run records its agents' env, which can hold keys.
  writeFileSync(join(dir, "start.json"), JSON.stringify({ workflow, hash: compiled.hash, payload, ...(runtimeMode ? { runtimeMode } : {}), engine: "runner", ...backend, ...handoff } satisfies Start, null, 2), { mode: 0o600 });
}

/** Starts `agentflows run` for the run as a detached process with its output in runner.log. */
export function spawnRunner(runsDir: string, runId: string) {
  const out = openSync(join(runsDir, runId, "runner.log"), "a");
  const child = spawn(process.execPath, [CLI, "run", runId, "--runs", runsDir], { detached: true, stdio: ["ignore", out, out] });
  closeSync(out);
  child.unref();
  return child;
}

/** The body of `agentflows run`: runs or resumes one run to its end, pause or cancel. */
export async function runRunner(runsDir: string, runId: string, backend: AgentBackend): Promise<RunDetail> {
  const dir = join(runsDir, runId);
  const release = takeLock(dir);
  try {
    const start = readStart(runsDir, runId);
    // Before the workflow loads, so its command steps and agents never see AZURE_DEVOPS_EXT_PAT off an Azure Boards project (#511).
    scopeRunEnv(start.payload);
    const file = join(dir, "workflow.ts");
    const source = readFileSync(file, "utf8");
    if (hashOf(source.slice(source.indexOf("\n") + 1)) !== start.hash) throw new Error(`workflow.ts does not match its hash ${start.hash}`);
    const root = (await loadWorkflowFile(file)).find((d) => d.name === start.workflow);
    if (!root) throw new Error(`workflow.ts did not register ${start.workflow}`);
    return await Effect.runPromise(runDefinition(root, start.payload, { runId, runsDir, backend, ...(start.runtimeMode ? { runtimeMode: start.runtimeMode } : {}) }));
  } catch (e) {
    // Paused, so the server does not restart a runner that cannot get going.
    const { state, emit } = openJournal(dir);
    if (state.detail && !state.detail.run.endedAt) emit({ event: "run_ended", set: { status: "paused", detail: `runner: ${(e as Error).message}`, endedAt: null } });
    throw e;
  } finally {
    release();
  }
}

/** Asks the run's runner to cancel; with no live runner, one is started to record it. */
export function cancelRun(runsDir: string, runId: string, reason: string) {
  const dir = join(runsDir, runId);
  if (!existsSync(join(dir, "start.json"))) throw Object.assign(new Error("This run was not started by the Flows runner."), { status: 400 });
  if (readRun(dir)?.run.endedAt) throw Object.assign(new Error("The run has already ended."), { status: 409 });
  requestCancel(runsDir, runId, reason);
  if (!lockHolder(dir)) spawnRunner(runsDir, runId);
}

/** Leaves the cancel for the run's runner, which reads cancel.json from its start; for a caller that knows the runner is alive. */
export const requestCancel = (runsDir: string, runId: string, reason: string) => writeFileSync(join(runsDir, runId, "cancel.json"), JSON.stringify({ reason }));

/** Top-level runner runs that were running or waiting when their runner died. Paused runs wait for a person. */
export function orphans(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir).filter((id) => {
    const dir = join(runsDir, id);
    if (id.includes(".") || !existsSync(join(dir, "start.json"))) return false;
    const run = readRun(dir)?.run;
    return !!run && !run.endedAt && isActiveRun(run.status) && !lockHolder(dir);
  });
}
