// Run-source adapter for runs on the Flows runner with real agents (start.json records their agents and models).
// Questions, cancel and the run record work as for simulated runs; this adds each run's agents, the agent steps'
// transcripts (runs/<runId>/steps/<step>.jsonl) and their usage from the journal.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readRun } from "../runner/host.ts";
import type { RunAdapter, Transcript, UsageAgent, UsageRun } from "./run-source.ts";
import { runnerFolders, startOf, topRunOf } from "./runner-folders.ts";

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The model a step's "model" line says ran: what the agent reported, else what was asked for (Copilot reports none). */
// shortcut: a step left on the agent's default model journals no model line, so its model is null; journal the session's current model in acp.ts to fill it.
const modelThatRan = (line: Record<string, unknown> | undefined) => {
  const known = (v: unknown) => (typeof v === "string" && v !== "not reported by the agent" ? v : undefined);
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

  return {
    ...folders,
    list: async () => {
      const listed = await folders.list();
      return { ...listed, runs: listed.runs.map((r) => ({ ...r, agents: agentsOf(r.run.runId) })) };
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
