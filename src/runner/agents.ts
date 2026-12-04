// The agent config (decision 4): which ACP agents the runner can start, the T3 instance ids they stand for, and the
// mapping a run resolves at start from each agent step's model to the agent and model it runs on.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import { RUNTIME_MODES, type AgentNode, type Flow, type ModelSelection } from "../model/flow.ts";
import { acpBackend, type AcpAgent, type ModeSetting } from "./acp.ts";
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
  /** The agent's own setting per runtime mode; `approval-required` needs one that makes the agent ask before it acts. */
  modes?: Record<string, ModeSetting>;
};

export type AgentConfig = Record<string, AgentEntry>;

export const DEFAULT_AGENTS: AgentConfig = {
  // Claude's `default` mode is "Manual: always ask"; it starts in `auto` or the user's own defaultMode, where it can approve requests itself.
  claude: { command: ["claude-agent-acp"], aliases: ["claudeAgent"], modes: { "approval-required": { option: "mode", value: "default" } } },
  // Copilot's allow_all `off` is "Manual: require approval for tool, path, and URL requests".
  copilot: { command: ["copilot", "--acp"], aliases: ["acpRegistry_github_copilot"], modelArg: "--model", modes: { "approval-required": { option: "allow_all", value: "off" } } },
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
  const text = readFileSync(file, "utf8");
  try {
    user = JSON.parse(text);
  } catch (e) {
    // The parser's message quotes the text around the error, which may be an env secret, so it stays in `cause`.
    throw new Error(`${file} is not valid JSON`, { cause: e });
  }
  if (!user || typeof user !== "object" || Array.isArray(user)) throw new Error(`${file}: expected an object of agents by id`);
  for (const [id, raw] of Object.entries(user as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file}: agent "${id}" must be an object`);
    const entry = { ...(Object.hasOwn(config, id) ? config[id] : {}), ...raw } as AgentEntry;
    const bad = (what: string) => new Error(`${file}: agent "${id}": ${what}`);
    if (!isStrings(entry.command, 1)) throw bad(`needs a command, a list of strings such as ["claude-agent-acp"]`);
    if (entry.aliases !== undefined && !isStrings(entry.aliases)) throw bad("aliases must be a list of strings");
    if (entry.modelArg !== undefined && (typeof entry.modelArg !== "string" || !entry.modelArg)) throw bad("modelArg must be a flag such as --model");
    const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
    if (entry.env !== undefined && !(isMap(entry.env) && Object.values(entry.env).every((v) => typeof v === "string"))) throw bad("env must map names to strings");
    if (
      entry.modes !== undefined &&
      !(isMap(entry.modes) && Object.entries(entry.modes).every(([k, m]) => RUNTIME_MODES.includes(k as never) && isMap(m) && typeof m.option === "string" && typeof m.value === "string"))
    )
      throw bad(`modes must map runtime modes (${RUNTIME_MODES.join(", ")}) to { "option": <config option id>, "value": <value> }`);
    if (entry.cancelGrace !== undefined && !(typeof entry.cancelGrace === "number" && entry.cancelGrace >= 0)) throw bad("cancelGrace must be milliseconds, 0 or more");
    config[id] = entry;
  }
  return config;
}

export const agentsFile = (dataDir: string) => join(dataDir, "agents.json");

/** The config limited to `ids` (the `--agents` flag); an id it does not have is an error. */
export function limitAgents(config: AgentConfig, ids: string[] | undefined): AgentConfig {
  if (!ids) return config;
  if (!ids.length) throw new Error("--agents needs at least one agent id");
  const unknown = ids.filter((id) => !Object.hasOwn(config, id));
  if (unknown.length) throw new Error(`no agent ${unknown.join(", ")} in the agent config; it has ${Object.keys(config).join(", ")}`);
  return Object.fromEntries(ids.map((id) => [id, config[id]]));
}

/** The agent an instance id names, by id or alias, or undefined. */
export const agentOf = (config: AgentConfig, instanceId: string) =>
  Object.hasOwn(config, instanceId) ? instanceId : Object.keys(config).find((id) => config[id].aliases?.includes(instanceId));

/** Every agent node in a flow and the subflows it runs, with the model selection it runs with. */
function agentNodes(flowId: string, library: Map<string, Flow>, seen = new Set<string>()): { flowId: string; node: AgentNode; sel: ModelSelection | undefined }[] {
  const flow = library.get(flowId);
  if (!flow || seen.has(flowId)) return [];
  seen.add(flowId);
  return flow.nodes.flatMap((n) => (n.kind === "agent" ? [{ flowId, node: n, sel: n.model ?? flow.model }] : n.kind === "subflow" ? agentNodes(n.flow, library, seen) : []));
}
const selections = (flowId: string, library: Map<string, Flow>) => agentNodes(flowId, library).filter((a) => !a.node.continueThreadOf).map((a) => a.sel);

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
export async function startAgents(
  flowId: string,
  library: Map<string, Flow>,
  payload: Record<string, string>,
  runsDir: string,
  runId: string,
  runtimeMode: RuntimeMode | undefined,
  config: AgentConfig,
  pick: { agent?: string; model?: string } = {},
  /** Aborts the check before the run (the CLI's Ctrl-C); its sessions close. */
  signal?: AbortSignal,
) {
  if (existsSync(join(runsDir, runId, "start.json"))) throw new Error(`run ${runId} already exists; resume it with  agentflows run ${runId}`);
  // shortcut: continuing another step's session is not built for ACP agents (#26), so such a flow is refused before any step spends tokens.
  const continued = agentNodes(flowId, library).find((a) => a.node.continueThreadOf);
  if (continued)
    throw new Error(`${continued.flowId}: step "${continued.node.id}" continues the session of "${continued.node.continueThreadOf}", which runs on real agents only once #26 lands; the run was not started`);
  const models = resolveModels(flowId, library, config, pick);
  const used = new Set(Object.values(models).map((m) => m.agent));
  const agents = Object.fromEntries(Object.entries(config).filter(([id]) => used.has(id)));
  await checkModels(agents, models, signal);
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload, runtimeMode, { ...(pick.agent ? { agent: pick.agent } : {}), agents, models });
  return spawnRunner(runsDir, runId);
}

/**
 * Opens one session per resolved agent and model, sets the model and closes it, so a model the agent does not offer (or
 * an agent that does not start) stops the run before any step spends tokens. No prompt is sent.
 */
// shortcut: a model passed through a command flag (Copilot's --model) cannot be checked: Copilot reports no model and takes any value; #25 lists its models.
export async function checkModels(agents: AgentConfig, models: Record<string, Resolved>, signal?: AbortSignal, timeoutMs = CHECK_TIMEOUT_MS) {
  const seen = new Set<string>();
  for (const { agent: id, model } of Object.values(models)) {
    if (!model || agents[id].modelArg || seen.has(`${id}/${model}`)) continue;
    seen.add(`${id}/${model}`);
    const cwd = mkdtempSync(join(tmpdir(), "agentflows-check-"));
    // Aborting kills the agent's group (acpBackend closes the session it was opening).
    const stop = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    try {
      const session = await acpBackend({ id, ...agents[id], model }).open(
        { runId: "check", step: "check", nodeId: "check", options: { project: cwd }, runtimeMode: "full-access", onUpdate: () => {}, permission: async () => false },
        stop,
      );
      await session.close();
    } catch (e) {
      const why = signal?.aborted ? "cancelled" : stop.aborted ? `${id} did not open a session within ${timeoutMs / 1000} seconds` : (e as Error).message;
      throw new Error(`checking ${id} before the run: ${why}; the run was not started`);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}

/** Real agents open a session in a few seconds (Claude about 1.5, Copilot about 5); a minute means one is stuck. */
const CHECK_TIMEOUT_MS = 60_000;

/** The body of `agentflows run`: the backend is the one start.json records, sim or real agents. */
export function runRecorded(runsDir: string, runId: string, sim: () => AgentBackend) {
  const start = readStart(runsDir, runId);
  return runRunner(runsDir, runId, start.agents && start.models ? agentsBackend({ ...start, agents: start.agents, models: start.models }) : sim());
}
