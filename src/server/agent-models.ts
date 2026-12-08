// The models the editor's model picker offers (#159): each agent in the agent config, detected the way `agentflows agents`
// detects it, with the models its session lists. Detection opens a session per agent, so a server keeps one result per
// agents.json and detects again only when that file changes or the editor asks for a fresh look.
import { existsSync, readFileSync } from "node:fs";
import { detectAgents, type AgentConfig, type Detection } from "../runner/agents.ts";
import { modelOption } from "../runner/acp.ts";

export type AgentModels = {
  /** The agent's id in the agent config. */
  id: string;
  /** The instance id a flow file names the agent by: its first alias (the T3 instance id), else its id. */
  instanceId: string;
  /** Every instance id that means this agent, so the editor can keep a step that names it by another one. */
  instanceIds: string[];
  /** The agent's own name, from its ACP handshake, when it gives one. */
  title?: string;
  /** The models its session lists, without its `default`; null when it lists none (Copilot takes its model as a command flag). */
  models: string[] | null;
  /** The reasoning efforts its session offers through a `reasoning_effort` option; empty when it has none. */
  efforts: string[];
  /** Why the agent cannot run here; its models are null then. */
  problem?: string;
};

/** The picker's view of each detected agent, in agent config order. */
export function agentModels(config: AgentConfig, detected: Record<string, Detection>): AgentModels[] {
  return Object.entries(config).map(([id, entry]) => {
    const d = detected[id] ?? { problem: "not detected" };
    const instanceIds = [...(entry.aliases ?? []), id];
    const base = { id, instanceId: instanceIds[0], instanceIds };
    if (d.problem) return { ...base, models: null, efforts: [], problem: d.problem };
    const options = d.options ?? [];
    const models = modelOption(options)?.values.filter((v) => v !== "default") ?? null;
    const efforts = options.find((o) => o.id === "reasoning_effort")?.values ?? [];
    const title = d.info?.title ?? d.info?.name;
    return { ...base, ...(title ? { title } : {}), models: models?.length ? models : null, efforts };
  });
}

/**
 * Detects the agents in `file`'s config once per version of that file; `fresh` detects again. A failed detection is
 * not kept, so the next call tries again.
 */
export function agentModelsCache(load: () => AgentConfig, file: string, detect: typeof detectAgents = detectAgents) {
  let kept: { text: string; result: Promise<AgentModels[]> } | undefined;
  return (fresh = false) => {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!fresh && kept?.text === text) return kept.result;
    const config = load();
    const result = detect(config).then((detected) => agentModels(config, detected));
    const entry = { text, result };
    kept = entry;
    result.catch(() => {
      if (kept === entry) kept = undefined;
    });
    return result;
  };
}
