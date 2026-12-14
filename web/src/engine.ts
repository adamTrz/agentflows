// Which engine, agent and model the Start dialog opens on.
import type { RunSource, RunView } from "../../src/model/run.ts";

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
