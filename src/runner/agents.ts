// The agent config (decision 4): which ACP agents the runner can start, the T3 instance ids they stand for, and the
// mapping a run resolves at start from each agent step's model to the agent and model it runs on.
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import { RUNTIME_MODES, type AgentNode, type Flow, type ModelSelection } from "../model/flow.ts";
import { validateFlow, type Issue } from "../model/validate.ts";
import { acpBackend, isModelMisfit, modelOption, type AcpAgent, type ModeSetting } from "./acp.ts";
import type { AgentBackend, AgentSession, RuntimeMode, SessionOption } from "./agent.ts";
import { prepareRun, readStart, runRunner, spawnRunner } from "./runner.ts";
import { NO_SUBSTITUTIONS, substitutionHint, targetText, type SubstitutionStore, type Substitutions, type Target } from "./substitutions.ts";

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

/** What a step's model selection runs on. A missing `model` leaves the agent's own default. `by` marks a substitution. */
export type Resolved = Target & { by?: "substitution" };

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

/** `--agent` and `--model`: every step on one agent, with that model or the agent's default. */
export type Pick = { agent?: string; model?: string };

export function checkPick(config: AgentConfig, pick: Pick) {
  if (pick.agent && !Object.hasOwn(config, pick.agent)) throw new Error(`--agent ${pick.agent} is not in the agent config (${Object.keys(config).join(", ")})`);
  if (pick.model && !pick.agent) throw new Error("--model needs --agent: it sets the model of every step on that agent");
}

/**
 * What a step's selection runs on: with `pick.agent`, that agent with `pick.model` or its default; else the selection's
 * substitution; else the agent its instance id names, by id or alias, keeping its model. Undefined when none applies.
 */
export function resolveOne(config: AgentConfig, sel: ModelSelection | undefined, pick: Pick, subs: Substitutions): Resolved | undefined {
  if (pick.agent) return { agent: pick.agent, ...(pick.model ? { model: pick.model } : {}) };
  if (!sel) return undefined;
  const sub = subs[modelKey(sel)];
  if (sub) return { ...sub, by: "substitution" };
  const agent = agentOf(config, sel.instanceId);
  return agent ? { agent, model: sel.model } : undefined;
}

/** An example target for a substitution: another agent in the config, else the same one with a placeholder model. */
const exampleTarget = (config: AgentConfig, not?: string) => Object.keys(config).find((id) => id !== not) ?? `${not ?? "claude"}/<model>`;

/** Resolves each step's model selection once, at start, through `resolveOne`; a step nothing resolves stops the start. */
// shortcut: an unmapped step stops the start with the line to add to the substitution store; the Start dialog asks instead once #39 lands.
export function resolveModels(flowId: string, library: Map<string, Flow>, config: AgentConfig, pick: Pick, subs: SubstitutionStore = NO_SUBSTITUTIONS): Record<string, Resolved> {
  checkPick(config, pick);
  const out: Record<string, Resolved> = {};
  for (const sel of selections(flowId, library)) {
    const key = modelKey(sel);
    if (out[key]) continue;
    const resolved = resolveOne(config, sel, pick, subs.map);
    if (!resolved && !sel) throw new Error(`${flowId}: a step names no model, so it runs on no agent; give the flow a model, or pick an agent with --agent`);
    if (!resolved)
      throw new Error(`${flowId}: a step uses "${key}", and no agent in the config (${Object.keys(config).join(", ")}) answers to "${sel!.instanceId}"; ${substitutionHint(subs.file, key, exampleTarget(config))}, or pick one with --agent`);
    if (!Object.hasOwn(config, resolved.agent)) throw new Error(`${subs.file} maps "${key}" to ${targetText(resolved)}, but the agent config has no ${resolved.agent} (it has ${Object.keys(config).join(", ")})`);
    out[key] = resolved;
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
      const sel = o.options.model as ModelSelection | undefined;
      const agent: AcpAgent = {
        id: resolved.agent,
        ...entry,
        ...(resolved.model ? { model: resolved.model } : {}),
        ...(sel?.options?.length ? { options: sel.options } : {}),
        ...(resolved.by === "substitution" ? { substitution: { from: key, to: targetText(resolved) } } : {}),
      };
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
  pick: Pick = {},
  /** Aborts the check before the run (the CLI's Ctrl-C); its sessions close. */
  signal?: AbortSignal,
  subs: SubstitutionStore = NO_SUBSTITUTIONS,
) {
  if (existsSync(join(runsDir, runId, "start.json"))) throw new Error(`run ${runId} already exists; resume it with  agentflows run ${runId}`);
  // shortcut: continuing another step's session is not built for ACP agents (#26), so such a flow is refused before any step spends tokens.
  const continued = agentNodes(flowId, library).find((a) => a.node.continueThreadOf);
  if (continued)
    throw new Error(`${continued.flowId}: step "${continued.node.id}" continues the session of "${continued.node.continueThreadOf}", which runs on real agents only once #26 lands; the run was not started`);
  const models = resolveModels(flowId, library, config, pick, subs);
  const used = new Set(Object.values(models).map((m) => m.agent));
  const agents = Object.fromEntries(Object.entries(config).filter(([id]) => used.has(id)));
  await checkModels(agents, models, signal, CHECK_TIMEOUT_MS, pick.agent ? undefined : { ...subs, config });
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload, runtimeMode, { ...(pick.agent ? { agent: pick.agent } : {}), agents, models });
  return spawnRunner(runsDir, runId);
}

/**
 * Opens one session per resolved agent and model, sets the model and closes it, so a model the agent does not offer (or
 * an agent that does not start) stops the run before any step spends tokens. No prompt is sent.
 */
// shortcut: a model passed through a command flag (Copilot's --model) cannot be checked: Copilot lists no models over ACP (1.0.119) and takes any value; check it once Copilot reports them.
export async function checkModels(
  agents: AgentConfig,
  models: Record<string, Resolved>,
  signal?: AbortSignal,
  timeoutMs = CHECK_TIMEOUT_MS,
  /** Where a step that failed the check could be mapped, and the whole agent config to pick an example from; none for --agent. */
  subs?: SubstitutionStore & { config: AgentConfig },
) {
  const fail = (id: string, why: string, model?: string) => {
    const keys = (by: boolean) => Object.keys(models).filter((k) => k !== "default" && models[k].agent === id && !!models[k].by === by && (model === undefined || models[k].model === model));
    const mapped = keys(true);
    const unmapped = keys(false);
    // Another agent whose command is here; with none, mapping to another agent would fail the same way.
    const other = subs && Object.keys(subs.config).find((a) => a !== id && !commandProblem(a, subs.config[a]));
    const example = model ? `${id}/<a model it offers>` : other;
    let hint = "";
    if (subs && !signal?.aborted && mapped.length) hint = `; fix ${mapped.map((k) => `"${k}"`).join(", ")} in ${subs.file}`;
    else if (subs && !signal?.aborted && unmapped.length && example)
      hint = `; or ${substitutionHint(subs.file, unmapped[0], example)}${unmapped.length > 1 ? `, and likewise ${unmapped.slice(1).map((k) => `"${k}"`).join(", ")}` : ""}`;
    return new Error(`checking ${id} before the run: ${why}${hint}; the run was not started`);
  };
  for (const id of new Set(Object.values(models).map((m) => m.agent))) {
    const missing = commandProblem(id, agents[id]);
    if (missing) throw fail(id, missing);
  }
  const seen = new Set<string>();
  for (const { agent: id, model } of Object.values(models)) {
    if (!model || agents[id].modelArg || seen.has(`${id}/${model}`)) continue;
    seen.add(`${id}/${model}`);
    try {
      await probe({ id, ...agents[id], model }, signal, timeoutMs, () => {});
    } catch (e) {
      throw fail(id, (e as Error).message, isModelMisfit(e) ? model : undefined);
    }
  }
}

/** The claude-agent-acp version the runner is tested with, and how to install it; users install it themselves (decision 4). */
export const CLAUDE_ACP = { version: "0.113.0", install: "npm install -g @agentclientprotocol/claude-agent-acp@0.113.0" };

const runnable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
const onPath = (command: string, env: Record<string, string> | undefined) => (env?.PATH ?? process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));

/** Why the agent's command cannot start, with the way to install it, or undefined when it is found. */
export function commandProblem(id: string, entry: AgentEntry) {
  const command = entry.command[0];
  // A relative path would resolve against each step's project folder, so only names on PATH and absolute paths are taken.
  const files = isAbsolute(command) ? [command] : command.includes("/") ? [] : onPath(command, entry.env);
  if (files.some(runnable)) return undefined;
  const unrunnable = files.find((f) => existsSync(f));
  const why = unrunnable
    ? `${unrunnable} is not an executable file`
    : isAbsolute(command)
      ? `${command} does not exist`
      : command.includes("/")
        ? `${command} is a relative path`
        : `${command} is not on PATH`;
  if (basename(command) === "claude-agent-acp") return `${why}; install the Claude Code ACP adapter, tested with version ${CLAUDE_ACP.version}:  ${CLAUDE_ACP.install}`;
  return `${why}; install it, or give ${id} an absolute command in agents.json`;
}

/** Opens a session with no prompt in a scratch folder, hands it to `use` and closes it, within `timeoutMs` and until `signal` aborts. */
async function probe<T>(agent: AcpAgent, signal: AbortSignal | undefined, timeoutMs: number, use: (session: AgentSession, info: Detection["info"]) => T): Promise<T> {
  const cwd = mkdtempSync(join(tmpdir(), "agentflows-check-"));
  // Aborting kills the agent's group (acpBackend closes the session it was opening).
  const stop = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let info: Detection["info"];
  try {
    const session = await acpBackend(agent).open(
      {
        runId: "check",
        step: "check",
        nodeId: "check",
        options: { project: cwd },
        runtimeMode: "full-access",
        onUpdate: (u) => {
          if (u.kind === "agent" && u.info && typeof u.info === "object") info = u.info as Detection["info"];
        },
        permission: async () => false,
      },
      stop,
    );
    try {
      return use(session, info);
    } finally {
      await session.close();
    }
  } catch (e) {
    throw new Error(signal?.aborted ? "cancelled" : stop.aborted ? `${agent.id} did not open a session within ${timeoutMs / 1000} seconds` : (e as Error).message);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export type Detection = {
  /** Why the agent cannot run here: its command is missing, or no session opened. The other fields are unset then. */
  problem?: string;
  info?: { name?: string; title?: string; version?: string };
  /** The values of the session's model option; unset when it has none, as with Copilot, which takes its model as a command flag. */
  models?: string[];
  /** Every config option the session offers (modes, permissions, model) with its values. */
  options?: SessionOption[];
};

/** Detects each agent in the config at once: its command exists, a session opens, and the models and options it offers. No prompt is sent. */
export async function detectAgents(config: AgentConfig, signal?: AbortSignal, timeoutMs = CHECK_TIMEOUT_MS): Promise<Record<string, Detection>> {
  const detect = async (id: string, entry: AgentEntry): Promise<Detection> => {
    const missing = commandProblem(id, entry);
    if (missing) return { problem: missing };
    try {
      return await probe({ id, ...entry }, signal, timeoutMs, (session, info) => {
        const options = session.options ?? [];
        const models = modelOption(options)?.values;
        return { ...(info ? { info } : {}), ...(models ? { models } : {}), options };
      });
    } catch (e) {
      return { problem: `no session opened: ${(e as Error).message}` };
    }
  };
  return Object.fromEntries(await Promise.all(Object.entries(config).map(async ([id, entry]) => [id, await detect(id, entry)] as const)));
}

/** The agents the flows' steps run on, subflows included, so detection starts only those. */
export const agentsNamed = (flowIds: Iterable<string>, library: Map<string, Flow>, config: AgentConfig, pick: Pick = {}, subs: Substitutions = {}) =>
  new Set([...flowIds].flatMap((f) => agentNodes(f, library).map((a) => resolveOne(config, a.sel, pick, subs)?.agent)).filter((id) => id !== undefined));

/**
 * Detection for `check --runner`: the agents the flows name, and, when a step resolves to no agent or to one that
 * cannot run here, every other agent in the config too, so readiness can name one to map that step to, as start does.
 */
export async function detectForCheck(flowIds: string[], library: Map<string, Flow>, config: AgentConfig, pick: Pick, subs: Substitutions, signal?: AbortSignal) {
  const named = agentsNamed(flowIds, library, config, pick, subs);
  const only = (ids: Iterable<string>) => Object.fromEntries([...ids].filter((id) => Object.hasOwn(config, id)).map((id) => [id, config[id]]));
  const detected = await detectAgents(only(named), signal);
  const unresolved = !pick.agent && flowIds.some((f) => agentNodes(f, library).some((a) => a.sel && !a.node.continueThreadOf && !resolveOne(config, a.sel, pick, subs)));
  if (!unresolved && Object.values(detected).every((d) => !d.problem)) return detected;
  return { ...detected, ...(await detectAgents(only(Object.keys(config).filter((id) => !named.has(id))), signal)) };
}

/** Keys of the store that no step of any flow in the library uses, such as a typo. */
export const unusedSubstitutions = (library: Map<string, Flow>, subs: Substitutions) => {
  const used = new Set([...library.keys()].flatMap((f) => agentNodes(f, library).map((a) => modelKey(a.sel))));
  return Object.keys(subs).filter((k) => !used.has(k));
};

/**
 * Runner readiness, the counterpart of T3's checkModels (src/model/models.ts): each step the run would start, subflows
 * included, against what detection found for the agent it resolves to (through `pick` and the substitutions as `start`
 * does), and each approval-required step against the asking mode that agent offers. `runtimeMode` is the per-user default.
 * A step whose agent is missing or cannot run here, or whose model it does not offer, is a warning that names the
 * substitution to add (decision 6); with `--agent`, or once a substitution maps it, the same problem is an error.
 * A path in a subflow is prefixed with its flow id.
 */
export function checkRunner(
  flowId: string,
  library: Map<string, Flow>,
  config: AgentConfig,
  detected: Record<string, Detection>,
  runtimeMode: RuntimeMode = "full-access",
  pick: Pick = {},
  subs: SubstitutionStore = NO_SUBSTITUTIONS,
): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const flow = library.get(flowId);
  if (!flow || validateFlow(flow).length) return { errors, warnings };
  checkPick(config, pick);
  const seen = new Set<string>();
  const push = (list: Issue[], issue: Issue) => {
    const key = `${issue.code} ${issue.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(issue);
  };
  const agents = Object.keys(config).join(", ");
  /** An example target: a detected agent other than `not`, with a model it offers; undefined when none can run here. */
  const example = (not?: string) => {
    const id = Object.keys(config).find((a) => a !== not && detected[a] && !detected[a].problem);
    const model = id && detected[id].models?.find((v) => v !== "default");
    return model ? `${id}/${model}` : id;
  };
  for (const { flowId: owner, node, sel } of agentNodes(flowId, library)) {
    const callee = library.get(owner)!;
    const at = (path: string) => (owner === flowId ? path : `${owner}: ${path}`);
    const i = callee.nodes.indexOf(node);
    // shortcut: start refuses continueThreadOf on real agents; drop this error when #26 continues sessions.
    if (node.continueThreadOf) {
      push(errors, { code: "continues_thread", path: at(`nodes[${i}]`), message: `Step "${node.id}" continues the session of "${node.continueThreadOf}", which runs on real agents only once #26 lands.` });
      continue;
    }
    const path = at(pick.agent ? `nodes[${i}]` : node.model ? `nodes[${i}].model` : "model");
    if (!pick.agent && !sel) {
      push(errors, { code: "no_model", path: at(`nodes[${i}]`), message: `Step "${node.id}" names no model, so it runs on no agent. Give the flow a model, or start with --agent.` });
      continue;
    }
    const key = modelKey(sel);
    const resolved = resolveOne(config, sel, pick, subs.map);
    const mapped = resolved?.by === "substitution";
    /** A problem a substitution to `target` can solve is a warning while nothing maps the step; an error with no target, or once mapped. */
    const problem = (code: string, why: string, target: string | undefined) =>
      mapped || pick.agent || !target
        ? push(errors, { code, path, message: mapped ? `${why} (${subs.file} maps "${key}" to ${targetText(resolved!)}).` : `${why}.` })
        : push(warnings, {
            code: "needs_substitution",
            path,
            message: `${why}, so the run needs a substitution: ${substitutionHint(subs.file, key, target)}.${(node.runtimeMode ?? runtimeMode) === "approval-required" ? " The asking mode for approval-required is checked on the agent it maps to, once mapped." : ""}`,
          });
    if (!resolved) {
      problem("agent_unknown", `No agent in the agent config (${agents}) answers to "${sel!.instanceId}"`, example());
      continue;
    }
    const { agent: id, model } = resolved;
    if (mapped) push(warnings, { code: "substituted", path, message: `Runs on ${targetText(resolved)} instead of "${key}", as ${subs.file} maps it.` });
    if (!Object.hasOwn(config, id)) {
      push(errors, { code: "agent_unknown", path, message: `${subs.file} maps "${key}" to ${targetText(resolved)}, but the agent config (${agents}) has no ${id}.` });
      continue;
    }
    const found = detected[id];
    if (!found || found.problem) {
      problem("agent_unavailable", `${id} cannot run here: ${found?.problem ?? "it was not detected"}`, example(id));
      continue;
    }
    if (model !== undefined && found.models && !found.models.includes(model)) {
      const other = found.models.find((v) => v !== "default") ?? found.models[0];
      if (mapped || pick.agent)
        push(errors, { code: "unknown_model", path, message: `${id} does not offer model "${model}". It offers: ${found.models.join(", ") || "none"}.${mapped ? ` Fix "${key}" in ${subs.file}.` : other ? ` Start with --agent ${id} --model ${other} to run every step on it.` : ""}` });
      else problem("unknown_model", `${id} does not offer model "${model}" (it offers ${found.models.join(", ") || "none"})`, other && `${id}/${other}`);
    } else if (model !== undefined && !found.models && config[id].modelArg)
      push(warnings, { code: "model_unlisted", path, message: `${id} lists no models over ACP and takes its model through ${config[id].modelArg}, so "${model}" was not checked.` });
    else if (model !== undefined && !found.models)
      push(errors, { code: "no_model_option", path, message: `${id} offers no model option, so "${model}" cannot be set. Give ${id} a modelArg in agents.json.` });
    if ((node.runtimeMode ?? runtimeMode) !== "approval-required") continue;
    const modePath = at(node.runtimeMode ? `nodes[${i}].runtimeMode` : `nodes[${i}]`);
    const asking = config[id].modes?.["approval-required"];
    if (!asking) push(errors, { code: "no_asking_mode", path: modePath, message: `${id} has no asking mode in agents.json (modes["approval-required"]), so approval-required cannot be enforced.` });
    else if (!found.options?.find((o) => o.id === asking.option)?.values.includes(asking.value))
      push(errors, { code: "asking_mode_unoffered", path: modePath, message: `${id} does not offer ${asking.option}=${asking.value}, so approval-required cannot be enforced.` });
  }
  return { errors, warnings };
}

/** Real agents open a session in a few seconds (Claude about 1.5, Copilot about 5); a minute means one is stuck. */
const CHECK_TIMEOUT_MS = 60_000;

/** The body of `agentflows run`: the backend is the one start.json records, sim or real agents. */
export function runRecorded(runsDir: string, runId: string, sim: () => AgentBackend) {
  const start = readStart(runsDir, runId);
  return runRunner(runsDir, runId, start.agents && start.models ? agentsBackend({ ...start, agents: start.agents, models: start.models }) : sim());
}
