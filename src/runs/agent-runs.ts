// Run-source adapter for runs on the Flows runner with real agents (start.json records their agents and models).
// Questions, cancel and the run record work as for simulated runs; this adds each run's agents, the agent steps'
// transcripts (runs/<runId>/steps/<step>.jsonl) and their usage from the journal.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isOpenRun } from "../model/run.ts";
import { NOT_REPORTED } from "../runner/acp.ts";
import { readRun } from "../runner/host.ts";
import type { RunAdapter, Transcript, UsageAgent, UsageRun } from "./run-source.ts";
import type { StepCost } from "./run-usage.ts";
import { runnerFolders, startOf, topRunOf } from "../server/runner-folders.ts";
import { childWaitingIn } from "./child-waiting.ts";

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The model a step's "model" line says ran: what the agent reported, else what was asked for (Copilot reports none); null for a default model the agent does not report. */
const modelThatRan = (line: Record<string, unknown> | undefined) => {
  const known = (v: unknown) => (typeof v === "string" && v !== NOT_REPORTED ? v : undefined);
  return known(line?.reported) ?? known(line?.requested) ?? known(line?.model) ?? null;
};

export function agentRuns(runsDir: string): RunAdapter {
  const folders = runnerFolders(runsDir, "runner");
  /** The agents a run's steps resolved to at start, in the order the flow first uses them. */
  const agentsOf = (runId: string) => [...new Set(Object.values(startOf(runsDir, runId)?.models ?? {}).map((m) => m.agent))];

  /** What the run was started with: each flow model's agent and model, and the agent every step was put on, if one was. */
  const pickOf = (runId: string) => {
    const start = startOf(runsDir, runId);
    return { models: start?.models ?? {}, ...(start?.agent ? { agent: start.agent } : {}) };
  };

  const transcript = (runId: string, step: string): Transcript => {
    const steps = join(runsDir, runId, "steps");
    const file = resolve(steps, `${step}.jsonl`);
    if (relative(steps, file).startsWith("..")) throw httpError(400, `The run has no step "${step}".`);
    if (!existsSync(file)) throw httpError(404, `"${step}" has no transcript yet: only agent steps keep one, once their session opens.`);
    // shortcut: the whole file, unpaged; page it when long agent turns make the response slow.
    const lines = readFileSync(file, "utf8")
      .split("\n")
      .flatMap((l) => {
        try {
          return l ? [JSON.parse(l)] : [];
        } catch {
          return [];
        }
      });
    const ran = lines.findLast((l) => l.kind === "model");
    const agents = agentsOf(runId);
    return {
      step,
      agent: typeof ran?.agent === "string" ? ran.agent : agents.length === 1 ? agents[0] : null,
      model: modelThatRan(ran),
      sessionIds: [...new Set(lines.filter((l) => l.kind === "session" && typeof l.sessionId === "string").map((l) => l.sessionId as string))],
      lines,
    };
  };

  const usageOf = (runId: string, now: number): UsageAgent[] =>
    (readRun(join(runsDir, runId))?.steps ?? [])
      .filter((s) => s.kind === "agent" && (s.usage || s.threadId))
      .map((s) => {
        const t = existsSync(join(runsDir, runId, "steps", `${s.name}.jsonl`)) ? transcript(runId, s.name) : null;
        const turns = t?.lines.filter((l) => l.kind === "prompt").length ?? 0;
        // The agent's last report of its context: tokens in use and the window's size.
        const fill = t?.lines.findLast((l) => l.kind === "usage_update" && typeof l.used === "number");
        return {
          runId,
          step: s.name,
          agent: t?.agent ?? null,
          model: t?.model ?? null,
          ms: Math.max(0, (s.endedAt ? Date.parse(s.endedAt) : now) - Date.parse(s.startedAt)),
          turns,
          counted: s.usage ? turns : 0,
          inputTokens: s.usage?.inputTokens ?? 0,
          outputTokens: s.usage?.outputTokens ?? 0,
          cost: s.usage?.cost ?? null,
          context: (fill?.used as number | undefined) ?? null,
          window: typeof fill?.size === "number" ? fill.size : null,
        };
      });

  // The run view asks on every poll, so each transcript is read once and then only from where the last count ended.
  // By run folder, then step; a folder's entry goes once the folder does.
  const prompts = new Map<string, Map<string, { at: number; count: number }>>();
  /** How many prompts a step's transcript holds, counted without parsing it; 0 when it has none yet. */
  const promptsIn = (runId: string, step: string) => {
    const file = join(runsDir, runId, "steps", `${step}.jsonl`);
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (!size) return 0;
    const ofRun = prompts.get(runId) ?? new Map<string, { at: number; count: number }>();
    prompts.set(runId, ofRun);
    let seen = ofRun.get(step) ?? { at: 0, count: 0 };
    if (size < seen.at) seen = { at: 0, count: 0 };
    if (size > seen.at) {
      const fresh = Buffer.alloc(size - seen.at);
      try {
        const fd = openSync(file, "r");
        try {
          readSync(fd, fresh, 0, fresh.length, seen.at);
        } finally {
          closeSync(fd);
        }
      } catch {
        return seen.count;
      }
      // Whole lines only, so a prompt line half written is counted on the next read.
      const end = fresh.lastIndexOf(10) + 1;
      seen = { at: seen.at + end, count: seen.count + (fresh.subarray(0, end).toString("utf8").match(/"kind":"prompt"/g)?.length ?? 0) };
      ofRun.set(step, seen);
    }
    return seen.count;
  };

  /** When each run.json of the group last changed: a resumed run rewrites its own, so a kept total is read again. */
  // A run folder can be removed between the listing and this read (a cleanup, a person); it then reads as gone, never as an error.
  const changedAt = (file: string) => {
    try {
      return statSync(file).mtimeMs;
    } catch {
      return "gone";
    }
  };
  const signatureOf = (group: string[]) => group.map((d) => `${d}:${changedAt(join(runsDir, d, "run.json"))}`).join(",");

  /** The agent steps that reported usage in the group's runs, and whether all of those runs ended. */
  const costsOf = (group: string[], turns: boolean) => {
    let ended = true;
    const steps: StepCost[] = [];
    for (const d of group) {
      const detail = readRun(join(runsDir, d));
      if (!detail || isOpenRun(detail.run.status) || !detail.run.endedAt) ended = false;
      for (const s of detail?.steps ?? []) {
        if (s.kind !== "agent" || !s.usage) continue;
        const u = s.usage;
        // A running step's last prompt is a turn in flight, whose tokens the journal doesn't have yet. With no transcript
        // to count, the turns are unknown (0), and the heavy rule leaves the step out.
        const prompts = turns ? promptsIn(d, s.name) - (s.status === "running" ? 1 : 0) : 0;
        steps.push({ runId: d, step: s.name, turns: Math.max(0, prompts), inputTokens: u.inputTokens, outputTokens: u.outputTokens, totalTokens: u.totalTokens || u.inputTokens + u.outputTokens, cost: u.cost ?? null });
      }
    }
    return { steps, ended };
  };
  // An ended run's usage no longer changes, so the run list's poll reads its journals once, until a resume changes one.
  const endedCosts = new Map<string, { signature: string; steps: StepCost[] }>();

  return {
    ...folders,
    costs: async (runIds, { turns }) => {
      // One listing of the runs folder per call: it finds each run's subflow runs, and what was kept for a removed run goes.
      const names = readdirSync(runsDir);
      const present = new Set(names);
      for (const key of endedCosts.keys()) if (!present.has(key.slice(1))) endedCosts.delete(key);
      for (const d of prompts.keys()) if (!present.has(d)) prompts.delete(d);
      /** The run folders of `runId` and its subflow runs (`<runId>.<…>`). */
      const groupOf = (runId: string) => names.filter((d) => (d === runId || d.startsWith(`${runId}.`)) && folders.has(d));
      return new Map(
        runIds.map((runId) => {
          const key = `${turns ? "t" : "-"}${runId}`;
          const group = groupOf(runId);
          const signature = signatureOf(group);
          const kept = endedCosts.get(key);
          if (kept?.signature === signature) return [runId, kept.steps];
          const { steps, ended } = costsOf(group, turns);
          if (ended) endedCosts.set(key, { signature, steps });
          else endedCosts.delete(key);
          return [runId, steps];
        }),
      );
    },
    list: async () => {
      const listed = await folders.list();
      return { ...listed, runs: listed.runs.map((r) => ({ ...r, agents: agentsOf(r.run.runId) })), childWaiting: childWaitingIn(runsDir, folders.has, listed.runs) };
    },
    detail: async (runId) => ({ ...(await folders.detail(runId)), agents: agentsOf(runId), ...pickOf(runId) }),
    transcript: async (...args) => transcript(...args),
    // Subflow runs count in the run that started them, as on T3.
    // shortcut: rereads every runner run's journal and transcripts per request; cache ended runs when the Usage page gets slow.
    usage: async () => {
      const now = Date.now();
      const all = readdirSync(runsDir).filter((d) => folders.has(d));
      return (await folders.list()).runs.map(({ run, input }): UsageRun => ({
        runId: run.runId,
        workflow: run.workflow,
        status: run.status,
        startedAt: run.startedAt,
        endedAt: run.endedAt ?? null,
        input: input ?? {},
        agents: all.filter((d) => topRunOf(d) === run.runId).flatMap((d) => usageOf(d, now)),
      }));
    },
  };
}
