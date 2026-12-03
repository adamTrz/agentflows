// The agent config (decision 4): which ACP agents the runner can start, the T3 instance ids they stand for, and the
// mapping a run resolves at start from each agent step's model to the agent and model it runs on.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import type { Flow, ModelSelection } from "../model/flow.ts";
import { acpBackend, type AcpAgent } from "./acp.ts";
import type { AgentBackend, RuntimeMode } from "./agent.ts";
import { prepareRun, readStart, runRunner, spawnRunner } from "./runner.ts";

/** One agent as `agents.json` lists it, keyed by its id. */
export type AgentEntry = {
  /** The command that starts the agent speaking ACP on stdio. */
  command: string[];
  /** T3 instance ids in flow files that mean this agent. */
  aliases?: string[];
  env?: Record<string, string>;
  /** A command flag that picks the model, for an agent whose sessions offer no model option. */
  modelArg?: string;
  cancelGrace?: number;
};

export type AgentConfig = Record<string, AgentEntry>;

export const DEFAULT_AGENTS: AgentConfig = {
  claude: { command: ["claude-agent-acp"], aliases: ["claudeAgent"] },
  copilot: { command: ["copilot", "--acp"], aliases: ["acpRegistry_github_copilot"], modelArg: "--model" },
};

/** What a step's model selection runs on. A missing `model` leaves the agent's own default. */
export type Resolved = { agent: string; model?: string };

/** The key of a step's model selection in a run's mapping; a step with none is "default". */
export const modelKey = (sel: ModelSelection | undefined) => (sel ? `${sel.instanceId}/${sel.model}` : "default");

const isStrings = (v: unknown, min = 0): v is string[] => Array.isArray(v) && v.length >= min && v.every((s) => typeof s === "string" && s !== "");

/** The defaults, with `<data folder>/agents.json` laid over them per id: a field it sets replaces the default's. */
// shortcut: agents.json is read from the data folder (decision 11's current root); it moves with the user data folder of the publish-npm thread.
export function loadAgents(file: string): AgentConfig {
  const config: AgentConfig = structuredClone(DEFAULT_AGENTS);
  if (!existsSync(file)) return config;
  let user: unknown;
  try {
    user = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
  if (!user || typeof user !== "object" || Array.isArray(user)) throw new Error(`${file}: expected an object of agents by id`);
  for (const [id, raw] of Object.entries(user as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file}: agent "${id}" must be an object`);
    const entry = { ...(Object.hasOwn(config, id) ? config[id] : {}), ...raw } as AgentEntry;
    const bad = (what: string) => new Error(`${file}: agent "${id}": ${what}`);
    if (!isStrings(entry.command, 1)) throw bad(`needs a command, a list of strings such as ["claude-agent-acp"]`);
    if (entry.aliases !== undefined && !isStrings(entry.aliases)) throw bad("aliases must be a list of strings");
    if (entry.modelArg !== undefined && (typeof entry.modelArg !== "string" || !entry.modelArg)) throw bad("modelArg must be a flag such as --model");
    if (entry.env !== undefined && (typeof entry.env !== "object" || !Object.values(entry.env).every((v) => typeof v === "string"))) throw bad("env must map names to strings");
    if (entry.cancelGrace !== undefined && !(typeof entry.cancelGrace === "number" && entry.cancelGrace >= 0)) throw bad("cancelGrace must be milliseconds, 0 or more");
    config[id] = entry;
  }
  return config;
}

export const agentsFile = (dataDir: string) => join(dataDir, "agents.json");

/** The config limited to `ids` (the `--agents` flag); an id it does not have is an error. */
export function limitAgents(config: AgentConfig, ids: string[] | undefined): AgentConfig {
  if (!ids) return config;
  const unknown = ids.filter((id) => !Object.hasOwn(config, id));
  if (unknown.length) throw new Error(`no agent ${unknown.join(", ")} in the agent config; it has ${Object.keys(config).join(", ")}`);
  return Object.fromEntries(ids.map((id) => [id, config[id]]));
}

/** The agent an instance id names, by id or alias, or undefined. */
export const agentOf = (config: AgentConfig, instanceId: string) =>
  Object.hasOwn(config, instanceId) ? instanceId : Object.keys(config).find((id) => config[id].aliases?.includes(instanceId));

/** Every agent step's model selection in a flow and the subflows it runs. */
function selections(flowId: string, library: Map<string, Flow>, seen = new Set<string>()): (ModelSelection | undefined)[] {
  const flow = library.get(flowId);
  if (!flow || seen.has(flowId)) return [];
  seen.add(flowId);
  return flow.nodes.flatMap((n) => (n.kind === "agent" ? [n.model ?? flow.model] : n.kind === "subflow" ? selections(n.flow, library, seen) : []));
}

/**
 * Resolves each step's model selection once, at start. With `agent`, every step runs on it, with `model` or the
 * agent's default model; otherwise a step's instance id resolves through the config's ids and aliases, keeping its model.
 */
export function resolveModels(flowId: string, library: Map<string, Flow>, config: AgentConfig, pick: { agent?: string; model?: string }): Record<string, Resolved> {
  if (pick.agent && !Object.hasOwn(config, pick.agent)) throw new Error(`--agent ${pick.agent} is not in the agent config (${Object.keys(config).join(", ")})`);
  if (pick.model && !pick.agent) throw new Error("--model needs --agent: it sets the model of every step on that agent");
  const out: Record<string, Resolved> = {};
  for (const sel of selections(flowId, library)) {
    const key = modelKey(sel);
    if (out[key]) continue;
    if (pick.agent) out[key] = { agent: pick.agent, ...(pick.model ? { model: pick.model } : {}) };
    else {
      const agent = sel && agentOf(config, sel.instanceId);
      // shortcut: no substitution yet, so a step whose agent is missing stops the start; #38 asks what to run it on.
      if (!agent) throw new Error(`${flowId}: a step uses ${sel ? `"${sel.instanceId}"` : "no model"}, which no agent in the config (${Object.keys(config).join(", ")}) answers to; pick one with --agent`);
      out[key] = { agent, model: sel.model };
    }
  }
  return out;
}

/** What a real-agent run records in start.json, so a resumed run uses the same agents and models. */
export type AgentsStart = { agent?: string; agents: AgentConfig; models: Record<string, Resolved> };

/** The run's backend: each step's agent and model from the mapping recorded at start. */
export function agentsBackend(start: AgentsStart): AgentBackend {
  const grace = Object.values(start.agents).map((a) => a.cancelGrace).filter((g) => g !== undefined);
  return {
    id: start.agent ?? "acp",
    ...(grace.length ? { cancelGrace: Math.max(...grace) } : {}),
    open: (o, signal) => {
      // A continued step carries no model; acpBackend refuses it until #26.
      if (o.continueThread) throw new Error(`continuing another step's session is not built for ACP agents yet (#26)`);
      const key = modelKey(o.options.model as ModelSelection | undefined);
      const resolved = start.models[key];
      if (!resolved) throw new Error(`the run has no agent for model ${key}; it resolved ${Object.keys(start.models).join(", ") || "none"} at start`);
      const entry = start.agents[resolved.agent];
      if (!entry) throw new Error(`the run's agent config has no ${resolved.agent}`);
      const agent: AcpAgent = { id: resolved.agent, ...entry, ...(resolved.model ? { model: resolved.model } : {}) };
      return acpBackend(agent).open(o, signal);
    },
  };
}

/** Compiles `flowId` (once per run), records its agents and resolved models in start.json and starts a detached runner. */
export function startAgents(
  flowId: string,
  library: Map<string, Flow>,
  payload: Record<string, string>,
  runsDir: string,
  runId: string,
  runtimeMode: RuntimeMode | undefined,
  config: AgentConfig,
  pick: { agent?: string; model?: string } = {},
) {
  if (existsSync(join(runsDir, runId, "start.json"))) throw new Error(`run ${runId} already exists; resume it with  agentflows run ${runId}`);
  const models = resolveModels(flowId, library, config, pick);
  const used = new Set(Object.values(models).map((m) => m.agent));
  const agents = Object.fromEntries(Object.entries(config).filter(([id]) => used.has(id)));
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload, runtimeMode, { ...(pick.agent ? { agent: pick.agent } : {}), agents, models });
  return spawnRunner(runsDir, runId);
}

/** The body of `agentflows run`: the backend is the one start.json records, sim or real agents. */
export function runRecorded(runsDir: string, runId: string, sim: () => AgentBackend) {
  const start = readStart(runsDir, runId);
  return runRunner(runsDir, runId, start.agents && start.models ? agentsBackend({ ...start, agents: start.agents, models: start.models }) : sim());
}
