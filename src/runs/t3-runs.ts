// Run-source adapter for runs on T3's Workflows engine, read and driven through the `t3` CLI.
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isActiveRun, isOpenRun, type RunDetail } from "../model/run.ts";
import { runWorktree } from "../server/cleanup.ts";
import type { RunAdapter, Transcript } from "./run-source.ts";
import type { StepCost } from "./run-usage.ts";

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/** How many of a T3 agent step's latest thread messages its transcript reads (#380): enough for why it failed, bounded so the read stays quick. */
export const T3_MESSAGES = 20;

export type T3Deps = {
  /** Runs `t3 <args>` and resolves with its stdout. */
  cli: (args: string[]) => Promise<string>;
  /** Whether the CLI answered at start; the run list skips T3 when it did not. */
  connected: () => boolean;
  /** Each T3 run's input, which the CLI does not report. */
  runInputs: () => Map<string, Record<string, unknown>>;
  /** Where the local log of what a canvas saw goes: `<logDir>/<runId>/log.jsonl`. */
  logDir: string;
  /** By run id, each run's agent threads' token use, its subflow runs' included, which the CLI does not report. */
  stepCosts?: (runIds: string[]) => Map<string, StepCost[]>;
};

/** Runs `t3 <args>` through the configured CLI (e.g. ["node", "/path/bin.mjs"]) and resolves with its stdout. */
export const t3Command =
  (cli: string[] | null) =>
  (args: string[]) =>
    new Promise<string>((resolveRun, reject) => {
      if (!cli) return reject(new Error("T3 CLI not configured (set AGENTFLOWS_T3_CLI)"));
      execFile(cli[0], [...cli.slice(1), ...args], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
        err ? reject(new Error(`t3 ${args.join(" ")}: ${stderr || err.message}`.slice(0, 2000))) : resolveRun(stdout),
      );
    });

/** The top-level run each of `runs` belongs to, climbing `parentRunId` through `all`; a loop stops the climb. */
export function topRunsOf(all: { runId: string; parentRunId?: string | null }[], runs: { runId: string; parentRunId?: string | null }[]): Set<string> {
  const parent = new Map(all.map((r) => [r.runId, r.parentRunId ?? null]));
  const tops = new Set<string>();
  for (const r of runs) {
    let id = r.runId;
    const seen = new Set([id]);
    for (let up = parent.get(id); up && !seen.has(up); up = parent.get(id)) seen.add((id = up));
    tops.add(id);
  }
  return tops;
}

/** Whether every run above `run`, climbing `parentRunId` through `all`, is active; a run missing from `all` or a loop is not. */
function ancestorsActive(all: { runId: string; parentRunId?: string | null; status: unknown }[], run: { runId: string; parentRunId?: string | null }): boolean {
  const byId = new Map(all.map((r) => [r.runId, r]));
  const seen = new Set([run.runId]);
  for (let up = run.parentRunId; up; ) {
    const r = byId.get(up);
    if (!r || seen.has(up) || !isActiveRun(String(r.status))) return false;
    seen.add(up);
    up = r.parentRunId;
  }
  return true;
}

/** The run ids passed to the `t3` CLI: no leading `-`, so an id can't read as an option, and no path characters. */
export const isT3RunId = (runId: string) => /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(runId);

// `t3 workflow list --json` gives an array, or `{ runs }`; T3 may call a run's id `id`.
const listT3Runs = async (cli: T3Deps["cli"]): Promise<any[]> => {
  const listed = JSON.parse(await cli(["workflow", "list", "--json"]));
  return (Array.isArray(listed) ? listed : (listed.runs ?? [])).map((r: any) => ({ ...r, runId: r.runId ?? r.id }));
};

/**
 * The worktrees open T3 flow runs work in, subflow runs included: each one's "worktree" step result and the worktree
 * its input names. Rejects when T3 can't list its runs, or show an open one or give its input, so the sweep can keep every worktree.
 */
export async function openT3RunFolders(t3: Pick<T3Deps, "cli" | "runInputs">): Promise<Set<string>> {
  const out = new Set<string>();
  // Open unless T3 says it ended: a run with no status or no end time counts as open.
  const open = (await listT3Runs(t3.cli)).filter((r) => String(r.workflow).startsWith("flow-") && (!r.endedAt || typeof r.status !== "string" || isOpenRun(r.status)));
  if (!open.length) return out;
  const inputs = t3.runInputs();
  for (const r of open) {
    if (!isT3RunId(r.runId)) throw new Error(`T3 listed a run id the CLI can't be asked about: ${JSON.stringify(r.runId)}`);
    const raw = JSON.parse(await t3.cli(["workflow", "show", "--json", "--", r.runId]));
    const own = runWorktree(raw.steps ?? []);
    if (own) out.add(own);
    // `show` may leave out the input; a retry's worktree is only there, so a run whose input can't be read fails the read.
    const input = (raw.run ?? raw).input ?? inputs.get(r.runId);
    if (!input) throw new Error(`the input of open T3 run ${r.runId} could not be read`);
    if (typeof input.worktree === "string" && input.worktree) out.add(resolve(input.worktree));
  }
  return out;
}

export function t3Runs(t3: T3Deps): RunAdapter {
  const json = async (args: string[]) => JSON.parse(await t3.cli(args));
  const listRuns = () => listT3Runs(t3.cli);
  const lastSeen = new Map<string, string>();
  // Top-level runs the last list saw ended a while ago, and the totals read for them: an ended run's turns no longer
  // change, once T3 has had time to write its last turn's tokens.
  const ended = new Set<string>();
  const SETTLED_MS = 60_000;
  const endedCosts = new Map<string, StepCost[]>();
  return {
    source: "t3",
    poll: { watch: 5000, canvas: 1500 },
    // T3 is asked about any run no other adapter has, when its id is safe to pass to the CLI.
    // The run source picks an adapter only through `has`, so this is the one gate before `detail`, `answer` and `cancel`.
    has: isT3RunId,
    async list() {
      const all = t3.connected() ? await listRuns().catch(() => []) : [];
      const inputs = t3.runInputs();
      ended.clear();
      for (const r of all) {
        if (r.parentRunId) continue;
        if (r.endedAt && typeof r.status === "string" && !isOpenRun(r.status) && Date.now() - Date.parse(r.endedAt) >= SETTLED_MS) ended.add(r.runId);
        // A run T3 opened again is read afresh.
        else endedCosts.delete(r.runId);
      }
      // A run T3 no longer lists is forgotten.
      const listed = new Set(all.filter((r) => !r.parentRunId).map((r) => r.runId));
      for (const id of endedCosts.keys()) if (!listed.has(id)) endedCosts.delete(id);
      return {
        runs: all.filter((r) => String(r.workflow).startsWith("flow-") && !r.parentRunId).map((run) => ({ run, input: inputs.get(run.runId) })),
        // A parent can miss its child's end and wait forever.
        childEnded: new Set(all.filter((c) => c.parentRunId && c.endedAt).map((c) => `${c.parentRunId}/${c.parentStep}`)),
        // T3 also says `waiting` for a run at an agent step, so only a child at a question counts, and only while every
        // run above it is still active: a child left waiting under an ended parent has nothing to answer.
        childWaiting: topRunsOf(all, all.filter((c) => c.parentRunId && c.status === "waiting" && String(c.detail ?? "").startsWith("question ") && ancestorsActive(all, c))),
      };
    },
    // Normalizes `t3 workflow show --json` into the canvas shape; questions carry their request.
    async detail(runId) {
      const raw = await json(["workflow", "show", "--json", "--", runId]);
      const run = raw.run ?? raw;
      const steps = (raw.steps ?? []).map((s: any) => ({ ...s, request: s.request ?? s.question?.request }));
      // `show` leaves out what an open ask asked; `questions` has it.
      const questions = steps.some((s: any) => s.kind === "ask" && s.status === "running" && !s.request)
        ? (await json(["workflow", "questions", "--json"])).filter((q: any) => q.runId === runId)
        : [];
      for (const q of [...(raw.questions ?? []), ...questions]) {
        const step = steps.find((s: any) => s.name === q.name);
        if (step && !step.request) step.request = q.request;
      }
      // T3 sends choices as plain values plus `choiceDetails` for the described ones; the canvas wants one list.
      for (const step of steps) {
        const r = step.request;
        if (r?.choiceDetails) r.choices = r.choices.map((c: any) => r.choiceDetails.find((d: any) => d.value === c) ?? { value: c });
      }
      const children = steps.filter((s: any) => s.childRunId).map((s: any) => ({ runId: s.childRunId, step: s.name }));
      for (const ref of raw.references ?? []) if (ref.runId && ref.step) children.push({ runId: ref.runId, step: ref.step });
      // An invoke journals "<step>/start"; its child run is only findable through the run list.
      if (!children.length && steps.some((s: any) => s.name.endsWith("/start"))) {
        for (const r of await listRuns()) if (r.parentRunId === runId) children.push({ runId: r.runId, step: r.parentStep });
      }
      return { run: { ...run, input: run.input ?? t3.runInputs().get(runId) ?? null }, steps, children };
    },
    // A T3 agent step's log (#380) is its thread's latest messages, read on demand; T3 removes a workflow's threads in time,
    // and then the step's own `said`, if T3 kept one, is all there is. A 404 says plainly that there is no log.
    async transcript(runId, step): Promise<Transcript> {
      const raw = await json(["workflow", "show", "--json", "--", runId]);
      const s = (raw.steps ?? []).find((x: any) => x.name === step);
      if (!s) throw httpError(404, `The run has no step "${step}".`);
      const at = String(s.endedAt ?? s.startedAt ?? "");
      const said = typeof s.said === "string" && s.said ? [{ at, kind: "t3_message", role: "assistant", text: s.said }] : [];
      const base = { step, agent: null, model: null, sessionIds: [] };
      const none = (why: string) => {
        if (said.length) return { ...base, lines: said };
        throw httpError(404, `T3 has no log for this step: ${why}`);
      };
      if (typeof s.threadId !== "string" || !s.threadId) return none("it recorded no thread for it.");
      let shown: any;
      try {
        shown = await json(["thread", "show", "--json", "--messages", String(T3_MESSAGES), "--", s.threadId]);
      } catch (e) {
        // The CLI's error ends with what T3 said, such as "Thread … is no longer available."
        return none(String((e as Error).message).split("\n")[0].replace(/^t3 thread show .*?: /, "").slice(0, 300));
      }
      const lines = (Array.isArray(shown?.messages) ? shown.messages : [])
        .filter((m: any) => typeof m?.text === "string" && m.text.trim())
        .map((m: any) => ({ at, kind: "t3_message", role: String(m.role ?? ""), text: m.text }));
      const error = shown?.error && (typeof shown.error === "string" ? shown.error : (shown.error.message ?? JSON.stringify(shown.error)));
      if (error) lines.push({ at, kind: "t3_error", text: String(error).slice(0, 2000) });
      if (!lines.length) return none("its thread has no messages.");
      return { ...base, model: typeof shown?.thread?.model === "string" ? shown.thread.model : null, lines };
    },
    answer: async (runId, step, value) => void (await t3.cli(["workflow", "signal", "--run", runId, "--wait", step, "--", JSON.stringify(value)])),
    cancel: async (runId, reason) => void (await t3.cli(["workflow", "cancel", "--reason", reason, "--", runId])),
    // T3's database counts every turn, so `turns` costs nothing more here.
    async costs(runIds) {
      const read = runIds.filter((id) => !endedCosts.has(id));
      const fresh = read.length ? (t3.stepCosts?.(read) ?? new Map<string, StepCost[]>()) : new Map<string, StepCost[]>();
      for (const [id, steps] of fresh) if (ended.has(id)) endedCosts.set(id, steps);
      return new Map(runIds.flatMap((id): [string, StepCost[]][] => {
        const steps = endedCosts.get(id) ?? fresh.get(id);
        return steps ? [[id, steps]] : [];
      }));
    },
    // T3 keeps its own journal; this adds a local log of what the canvas saw change, for the run record.
    shown(detail: RunDetail) {
      const key = detail.run.runId;
      const sig = JSON.stringify([detail.run.status, detail.steps.map((s) => [s.name, s.status])]);
      if (lastSeen.get(key) === sig) return;
      lastSeen.set(key, sig);
      mkdirSync(join(t3.logDir, key), { recursive: true });
      appendFileSync(join(t3.logDir, key, "log.jsonl"), JSON.stringify({ at: new Date().toISOString(), status: detail.run.status, steps: detail.steps.map((s) => ({ name: s.name, status: s.status })) }) + "\n");
    },
  };
}
