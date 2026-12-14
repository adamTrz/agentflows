// Which engine, agent and model the Start dialog opens on, and the Usage page's cost cell.
import type { RunSource, RunView } from "../../src/model/run.ts";
import type { Usage } from "./api.ts";
import { costLabel } from "./transcript.ts";

export type EngineSettings = { t3: boolean; t3Cli: boolean; agents: string[]; agentsError: string | null };

/** The engine a new run starts on (decision 3): T3 when its CLI is set and answers, else the runner, else Simulate when the agent config does not load. */
export const defaultMode = (s: EngineSettings | null): RunSource => (s?.t3Cli && s.t3 ? "t3" : s?.agentsError ? "sim" : "runner");

/**
 * What a rerun opens on: the run's engine while it can still be picked, and on the runner the agent every step was put
 * on and its model, while that agent is still configured.
 */
export function rerunPick(s: EngineSettings | null, run?: Pick<RunView, "source" | "agent" | "models">): { mode: RunSource; agent: string; model: string } {
  const usable = run && (run.source === "t3" ? !!(s?.t3Cli && s.t3) : run.source === "runner" ? !s?.agentsError : true);
  const mode = usable ? run.source : defaultMode(s);
  const agent = mode === "runner" && run?.agent && s?.agents.includes(run.agent) ? run.agent : "";
  const models = new Set(Object.values(run?.models ?? {}).map((m) => (m.agent === agent ? (m.model ?? "") : null)));
  const model = agent && models.size === 1 ? ([...models][0] ?? "") : "";
  return { mode, agent, model };
}

/** Runner agents' cost per currency, never added across currencies (decision 10); "n/a" where none reports one, blank for T3 runs. */
export function costOf(runs: Pick<Usage["runs"][number], "engine" | "agents">[]): string {
  const agents = runs.filter((r) => r.engine === "runner").flatMap((r) => r.agents);
  const by = new Map<string, number>();
  for (const a of agents) if (a.cost) by.set(a.cost.currency, (by.get(a.cost.currency) ?? 0) + a.cost.amount);
  const reported = [...by].map(([currency, amount]) => costLabel({ currency, amount }));
  const missing = agents.some((a) => !a.cost);
  return !agents.length ? "" : reported.length ? `${reported.join(" + ")}${missing ? " (some unknown)" : ""}` : "unknown";
}
