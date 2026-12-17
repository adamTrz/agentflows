// The agent config (SPEC 6): which ACP agents the runner can start, the T3 instance ids they stand for, and the
// mapping a run resolves at start from each agent step's model to the agent and model it runs on.
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { compileFlow, workflowName } from "../compiler/compile.ts";
import { EFFORT_ID } from "../model/effort.ts";
import { DEFAULT_RUNTIME_MODE, RUNTIME_MODES, type AgentNode, type Flow, type ModelSelection } from "../model/flow.ts";
import { validateFlow, type Issue } from "../model/validate.ts";
import { acpBackend, isModelMisfit, modelMisfit, modelOption, type AcpAgent, type ModeSetting } from "./acp.ts";
import type { AgentBackend, AgentSession, RuntimeMode, SessionOption } from "./agent.ts";
import { prepareRun, readStart, runRunner, spawnRunner, type Handoff } from "./runner.ts";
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
  /** The agent's own setting per runtime mode, set at session start; `approval-required` needs one that makes the agent ask before it acts. */
  modes?: Record<string, ModeSetting>;
  /** Folders the agent loads skills from: `~/` is the user's home, a relative one is in the step's project folder. */
  skills?: string[];
};

export type AgentConfig = Record<string, AgentEntry>;

export const DEFAULT_AGENTS: AgentConfig = {
  // Claude's `default` mode is "Manual: always ask"; it starts in `auto` or the user's own defaultMode, where it can approve requests itself.
  claude: { command: ["claude-agent-acp"], aliases: ["claudeAgent"], skills: ["~/.claude/skills", ".claude/skills"], modes: { "approval-required": { option: "mode", value: "default" } } },
  // Copilot's allow_all `off` is "Manual: require approval for tool, path, and URL requests".
  copilot: { command: ["copilot", "--acp"], aliases: ["acpRegistry_github_copilot"], modelArg: "--model", skills: ["~/.copilot/skills", "~/.agents/skills", ".github/skills", ".agents/skills", ".claude/skills"], modes: { "approval-required": { option: "allow_all", value: "off" } } },
  // Codex runs sandboxed, so every runtime mode sets its mode (#114): its default `agent` ("Auto review") keeps network off.
  // `read-only` asks before edits and network, `workspace-write` edits the workspace without asking, `agent-full-access` has no sandbox.
  // The env flag keeps the adapter from skipping our `agentflows` MCP server when the user's Codex config has one by that name.
  // shortcut: the skill folders are not verified for Codex; check them in #116.
  codex: {
    command: ["codex-acp"],
    env: { DISABLE_MCP_CONFIG_FILTERING: "true" },
    skills: ["~/.codex/skills", ".codex/skills", ".agents/skills"],
    modes: {
      "full-access": { option: "mode", value: "agent-full-access" },
      auto: { option: "mode", value: "agent" },
      "auto-accept-edits": { option: "mode", value: "workspace-write" },
      "approval-required": { option: "mode", value: "read-only" },
    },
  },
};

/**
 * What a step's model selection runs on. A missing `model` leaves the agent's own default. `by` marks a substitution.
 * `fallback`: with --agent alone, the step's own model, which that agent does not offer, so it runs on its default (#528).
 */
export type Resolved = Target & { by?: "substitution"; fallback?: string };

/** The key of a step's model selection in a run's mapping; a step with none is "default". */
export const modelKey = (sel: ModelSelection | undefined) => (sel ? `${sel.instanceId}/${sel.model}` : "default");

const isStrings = (v: unknown, min = 0): v is string[] => Array.isArray(v) && v.length >= min && v.every((s) => typeof s === "string" && s !== "");

/** The defaults, with `<data folder>/agents.json` laid over them per id: a field it sets replaces the default's. */
// shortcut: agents.json is read from the data folder (ADR-0014); it moves with the user data folder of the publish-npm thread.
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
    if (entry.skills !== undefined && !isStrings(entry.skills)) throw bad("skills must be a list of folders");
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

/**
 * Whether a step's instance id names the agent `id` itself, by its id or one of its own aliases. `--agent` reads this
 * from the picked agent's entry alone, at start and in the backend, so both agree on which steps stay on their agent.
 */
const names = (id: string, entry: AgentEntry | undefined, instanceId: string) => instanceId === id || !!entry?.aliases?.includes(instanceId);

/** Every agent node in a flow and the subflows it runs, with the model selection it runs with. */
function agentNodes(flowId: string, library: Map<string, Flow>, seen = new Set<string>()): { flowId: string; node: AgentNode; sel: ModelSelection | undefined }[] {
  const flow = library.get(flowId);
  if (!flow || seen.has(flowId)) return [];
  seen.add(flowId);
  return flow.nodes.flatMap((n) => (n.kind === "agent" ? [{ flowId, node: n, sel: n.model ?? flow.model }] : n.kind === "subflow" ? agentNodes(n.flow, library, seen) : []));
}
/** The agent steps that open a session: a node continuing its own session opens it on its first visit; one continuing another node's runs on that node's agent. */
const opening = (flowId: string, library: Map<string, Flow>) => agentNodes(flowId, library).filter((a) => !a.node.continueThreadOf || a.node.continueThreadOf === a.node.id);
const selections = (flowId: string, library: Map<string, Flow>) => opening(flowId, library).map((a) => a.sel);

/** `--agent` and `--model`: every step on one agent, with that model, else the step's own model on that agent, else the agent's default. */
export type Pick = { agent?: string; model?: string };

export function checkPick(config: AgentConfig, pick: Pick) {
  if (pick.agent && !Object.hasOwn(config, pick.agent)) throw new Error(`--agent ${pick.agent} is not in the agent config (${Object.keys(config).join(", ")})`);
  if (pick.model && !pick.agent) throw new Error("--model needs --agent: it sets the model of every step on that agent");
}

/**
 * What a step's selection runs on: with `pick.agent`, that agent with `pick.model`, else with the step's own model when
 * the step already names that agent, else with its default; else the selection's substitution; else the agent its
 * instance id names, by id or alias, keeping its model. Undefined when none applies.
 */
export function resolveOne(config: AgentConfig, sel: ModelSelection | undefined, pick: Pick, subs: Substitutions): Resolved | undefined {
  if (pick.agent) {
    const own = !pick.model && sel && names(pick.agent, config[pick.agent], sel.instanceId);
    return { agent: pick.agent, ...(pick.model ? { model: pick.model } : own ? { model: sel.model } : {}) };
  }
  if (!sel) return undefined;
  const sub = subs[modelKey(sel)];
  if (sub) return { ...sub, by: "substitution" };
  const agent = agentOf(config, sel.instanceId);
  return agent ? { agent, model: sel.model } : undefined;
}

/** An example target for a substitution: another agent in the config, else the same one with a placeholder model. */
const exampleTarget = (config: AgentConfig, not?: string) => Object.keys(config).find((id) => id !== not) ?? `${not ?? "claude"}/<model>`;

/** Resolves each step's model selection once, at start, through `resolveOne`; a step nothing resolves stops the start. */
// The CLI stops with the line to add to the store; the server asks first (`substitutionAsks`), so it gets here only when every step resolves.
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
  // A node continuing another opens its own session only when it runs first, so its model resolves where an agent answers to it, without stopping the start.
  for (const { node, sel } of agentNodes(flowId, library)) {
    const key = modelKey(sel);
    if (!node.continueThreadOf || out[key]) continue;
    const resolved = resolveOne(config, sel, pick, subs.map);
    if (resolved && Object.hasOwn(config, resolved.agent)) out[key] = resolved;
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
    folders: true,
    ...(grace.length ? { cancelGrace: Math.max(...grace) } : {}),
    open: (o, signal) => {
      // A continued step runs on the agent of the step that opened the session: the host passes that step's model.
      const key = modelKey(o.options.model as ModelSelection | undefined);
      const resolved = start.models[key];
      if (!resolved) throw new Error(`the run has no agent for model ${key}; it resolved ${Object.keys(start.models).join(", ") || "none"} at start`);
      const entry = start.agents[resolved.agent];
      if (!entry) throw new Error(`the run's agent config has no ${resolved.agent}`);
      const sel = o.options.model as ModelSelection | undefined;
      // With --agent, a step moved off the agent its flow names drops its effort: an effort is chosen for one agent's models (#528).
      const moved = !!start.agent && !!sel && !names(resolved.agent, entry, sel.instanceId);
      // The flow stores its reasoning effort under EFFORT_ID; any other option, one named like an agent's own `effort` included, maps by meaning as before.
      // So does a step left on its agent with another model, --model's or the default it fell back to: the effort was chosen for its own model.
      const replaced = !!start.agent && !!sel && !moved && resolved.model !== sel.model;
      const effort = (id: string) => (moved || replaced || !!resolved.fallback) && id === EFFORT_ID;
      const why = moved
        ? `every step runs on ${resolved.agent}, not on the agent this step's flow names`
        : resolved.fallback
          ? `${resolved.agent} does not offer model ${resolved.fallback}, so this step runs on its default model`
          : `every step runs on model ${resolved.model ?? "the agent's default"}, not on ${sel?.model}, which this step's flow names`;
      const options = (sel?.options ?? []).filter((op) => !effort(op.id));
      const dropped = (sel?.options ?? []).filter((op) => effort(op.id)).map((op) => ({ id: op.id, value: String(op.value), why }));
      const agent: AcpAgent = {
        id: resolved.agent,
        ...entry,
        ...(resolved.model ? { model: resolved.model } : {}),
        ...(options.length ? { options } : {}),
        ...(dropped.length ? { dropped } : {}),
        ...(resolved.fallback ? { fallback: resolved.fallback } : {}),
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
  /** A start's hand-off brief and origin (#394), recorded in start.json. */
  handoff: Handoff = {},
) {
  if (existsSync(join(runsDir, runId, "start.json"))) throw new Error(`run ${runId} already exists; resume it with  agentflows run ${runId}`);
  const models = resolveModels(flowId, library, config, pick, subs);
  const used = new Set(Object.values(models).map((m) => m.agent));
  const agents = Object.fromEntries(Object.entries(config).filter(([id]) => used.has(id)));
  // With --agent alone, each model left is a step's own model on that agent: one it does not offer falls back to its default.
  const notes = await checkModels(agents, models, signal, CHECK_TIMEOUT_MS, pick.agent ? undefined : { ...subs, config }, { fallback: !!pick.agent && !pick.model, picked: pick.model });
  prepareRun(runsDir, runId, () => compileFlow(flowId, library, "runner"), workflowName(flowId), payload, runtimeMode, { ...(pick.agent ? { agent: pick.agent } : {}), agents, models }, handoff);
  return { child: spawnRunner(runsDir, runId), notes };
}

/**
 * Opens one session per resolved agent and model, sets the model and closes it, so a model the agent does not offer (or
 * an agent that does not start) stops the run before any step spends tokens. An agent that takes its model by command
 * flag (Copilot's --model) gets one session without the flag, and each of its models is checked against the ones its
 * model option lists (#528); one that lists none takes any value, so its models pass. Every other agent the run uses
 * gets one session too, so a signed-out agent stops the run here as well (#117). No prompt is sent.
 * With `fallback`, every agent's models are checked against its list that way. A model an agent does not list is
 * dropped from `models` (changed in place, recorded as `fallback`) instead of stopping the run, so its steps run on the
 * agent's default, and the returned notes say which; so is a command-flag model other than the `picked` one, which was
 * never checked before (a flow's or a substitution's), so a run that used to start still does. A `picked` model stops.
 */
export async function checkModels(
  agents: AgentConfig,
  models: Record<string, Resolved>,
  signal?: AbortSignal,
  timeoutMs = CHECK_TIMEOUT_MS,
  /** Where a step that failed the check could be mapped, and the whole agent config to pick an example from; none for --agent. */
  subs?: SubstitutionStore & { config: AgentConfig },
  { fallback = false, picked }: { fallback?: boolean; picked?: string } = {},
): Promise<string[]> {
  const notes: string[] = [];
  /** `kind` is set when a substitution can solve it: the agent's command is missing, or it does not offer the model. */
  const fail = (id: string, why: string, kind?: "missing" | "misfit", model?: string) => {
    const keys = (by: boolean) => Object.keys(models).filter((k) => k !== "default" && models[k].agent === id && !!models[k].by === by && (model === undefined || models[k].model === model));
    const mapped = keys(true);
    const unmapped = keys(false);
    // Another agent whose command is here; with none, mapping to another agent would fail the same way.
    const other = subs && Object.keys(subs.config).find((a) => a !== id && !commandProblem(a, subs.config[a]));
    const example = model ? `${id}/<a model it offers>` : other;
    let hint = "";
    // A failed session (timeout, crash, expired login) is not a question: mapping the step elsewhere would hide it for good.
    const base = kind === "misfit" ? why : `${id} cannot run here: ${why}`;
    const needs: Ask[] | undefined =
      subs && kind && !signal?.aborted
        ? [...mapped.map((key) => ({ key, why: `it maps to ${targetText(models[key])}, but ${base}`, steps: [] })), ...unmapped.map((key) => ({ key, why: base, steps: [] }))]
        : undefined;
    if (subs && !signal?.aborted && mapped.length) hint = `; fix ${mapped.map((k) => `"${k}"`).join(", ")} in ${subs.file}`;
    else if (subs && !signal?.aborted && unmapped.length && example)
      hint = `; or ${substitutionHint(subs.file, unmapped[0], example)}${unmapped.length > 1 ? `, and likewise ${unmapped.slice(1).map((k) => `"${k}"`).join(", ")}` : ""}`;
    return Object.assign(new Error(`checking ${id} before the run: ${why}${hint}; the run was not started`), needs?.length ? { needs } : {});
  };
  for (const id of new Set(Object.values(models).map((m) => m.agent))) {
    const missing = commandProblem(id, agents[id]);
    if (missing) throw fail(id, missing, "missing");
  }
  const seen = new Set<string>();
  const opened = new Set<string>();
  for (const id of new Set(Object.values(models).flatMap((m) => (m.model && (agents[m.agent].modelArg || fallback) ? [m.agent] : [])))) {
    let offered: string[] | undefined;
    try {
      offered = await probe({ id, ...agents[id] }, signal, timeoutMs, (session) => modelOption(session.options ?? [])?.values);
      opened.add(id);
    } catch (e) {
      throw fail(id, (e as Error).message);
    }
    if (!offered?.length) continue;
    for (const model of new Set(Object.values(models).flatMap((m) => (m.agent === id && m.model ? [m.model] : [])))) {
      if (offered.includes(model)) continue;
      if (!fallback && !(agents[id].modelArg && model !== picked)) throw fail(id, modelMisfit(id, model, offered), "misfit", model);
      const keys = Object.keys(models).filter((k) => models[k].agent === id && models[k].model === model);
      for (const k of keys) models[k] = { agent: id, ...(models[k].by ? { by: models[k].by } : {}), fallback: model };
      notes.push(`${id} does not offer model ${model} (it offers ${offered.join(", ")}), so the steps on ${keys.map((k) => `"${k}"`).join(", ")} run on its default model`);
    }
  }
  for (const { agent: id, model } of Object.values(models)) {
    if (!model || agents[id].modelArg || seen.has(`${id}/${model}`)) continue;
    seen.add(`${id}/${model}`);
    try {
      await probe({ id, ...agents[id], model }, signal, timeoutMs, () => {});
      opened.add(id);
    } catch (e) {
      const why = (e as Error).message;
      throw isModelMisfit(e) ? fail(id, why, "misfit", model) : fail(id, why);
    }
  }
  for (const id of new Set(Object.values(models).map((m) => m.agent))) {
    if (opened.has(id)) continue;
    try {
      await probe({ id, ...agents[id] }, signal, timeoutMs, () => {});
    } catch (e) {
      throw fail(id, (e as Error).message);
    }
  }
  return notes;
}

/** The claude-agent-acp version the runner is tested with, and how to install it; users install it themselves (SPEC 6). */
export const CLAUDE_ACP = { version: "0.113.0", install: "npm install -g @agentclientprotocol/claude-agent-acp@0.113.0" };
/** The codex-acp version the runner is pinned to (it releases about weekly); it brings its own `codex`, so no separate install. */
export const CODEX_ACP = { version: "2.13.0", install: "npm install -g @agentclientprotocol/codex-acp@2.13.0" };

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
  if (basename(command) === "codex-acp") return `${why}; install the Codex ACP adapter, pinned to version ${CODEX_ACP.version}:  ${CODEX_ACP.install}`;
  return `${why}; install it, or give ${id} an absolute command in agents.json`;
}

/** Opens a session with no prompt in a scratch folder, hands it to `use` and closes it, within `timeoutMs` and until `signal` aborts. */
async function probe<T>(agent: AcpAgent, signal: AbortSignal | undefined, timeoutMs: number, use: (session: AgentSession, info: Detection["info"]) => T): Promise<T> {
  const cwd = mkdtempSync(join(tmpdir(), "agentflows-check-"));
  // Aborting kills the agent's group (acpBackend closes the session it was opening).
  const stop = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let info: Detection["info"];
  try {
    // Without modes: a probe has no prompt to protect, so it neither raises the agent's mode nor fails on one (#114).
    const session = await acpBackend({ ...agent, modes: undefined }).open(
      {
        runId: "check",
        step: "check",
        nodeId: "check",
        cwd,
        options: { project: cwd },
        runtimeMode: "full-access",
        onUpdate: (u) => {
          if (u.kind === "agent" && u.info && typeof u.info === "object") info = u.info as Detection["info"];
        },
        permission: async () => ({ allowed: false }),
      },
      stop,
    );
    try {
      return use(session, info);
    } finally {
      await session.close();
    }
  } catch (e) {
    // The agent's own error is kept, so a model misfit stays one.
    throw signal?.aborted ? new Error("cancelled") : stop.aborted ? new Error(`${agent.id} did not open a session within ${timeoutMs / 1000} seconds`) : e;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export type Detection = {
  /** Why the agent cannot run here: its command is missing, or no session opened. The other fields are unset then. */
  problem?: string;
  info?: { name?: string; title?: string; version?: string };
  /** The values of the session's model option; unset when it has none (older Copilot releases list none and take their model as a command flag). */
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
  new Set([...flowIds].flatMap((f) => opening(f, library).map((a) => resolveOne(config, a.sel, pick, subs)?.agent)).filter((id) => id !== undefined));

/**
 * Detection for `check --runner`: the agents the flows name, and, when a step resolves to no agent or to one that
 * cannot run here, every other agent in the config too, so readiness can name one to map that step to, as start does.
 */
export async function detectForCheck(flowIds: string[], library: Map<string, Flow>, config: AgentConfig, pick: Pick, subs: Substitutions, signal?: AbortSignal) {
  const named = agentsNamed(flowIds, library, config, pick, subs);
  const only = (ids: Iterable<string>) => Object.fromEntries([...ids].filter((id) => Object.hasOwn(config, id)).map((id) => [id, config[id]]));
  const detected = await detectAgents(only(named), signal);
  const unresolved = !pick.agent && flowIds.some((f) => opening(f, library).some((a) => a.sel && !resolveOne(config, a.sel, pick, subs)));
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
 * does), and each step's runtime mode against the mode setting that agent offers (approval-required needs one). `runtimeMode` is the per-user default.
 * A step whose agent is missing or cannot run here, or whose model it does not offer, is a warning that names the
 * substitution to add (SPEC 6); with `--agent`, or once a substitution maps it, the same problem is an error.
 * A path in a subflow is prefixed with its flow id.
 */
export function checkRunner(
  flowId: string,
  library: Map<string, Flow>,
  config: AgentConfig,
  detected: Record<string, Detection>,
  runtimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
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
  for (const { flowId: owner, node, sel } of opening(flowId, library)) {
    const callee = library.get(owner)!;
    const at = (path: string) => (owner === flowId ? path : `${owner}: ${path}`);
    const i = callee.nodes.indexOf(node);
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
      // As start does: --agent alone, or a command-flag model other than --model's, falls back to the agent's default.
      if ((pick.agent && !pick.model) || (config[id].modelArg && model !== pick.model))
        push(warnings, { code: "model_fallback", path, message: `${id} does not offer model "${model}" (it offers ${found.models.join(", ") || "none"}), so the step runs on ${id}'s default model.` });
      else if (mapped || pick.agent)
        push(errors, { code: "unknown_model", path, message: `${id} does not offer model "${model}". It offers: ${found.models.join(", ") || "none"}.${mapped ? ` Fix "${key}" in ${subs.file}.` : other ? ` Start with --agent ${id} --model ${other} to run every step on it.` : ""}` });
      else problem("unknown_model", `${id} does not offer model "${model}" (it offers ${found.models.join(", ") || "none"})`, other && `${id}/${other}`);
    } else if (model !== undefined && !found.models && config[id].modelArg)
      push(warnings, { code: "model_unlisted", path, message: `${id} lists no models over ACP and takes its model through ${config[id].modelArg}, so "${model}" was not checked.` });
    else if (model !== undefined && !found.models)
      push(errors, { code: "no_model_option", path, message: `${id} offers no model option, so "${model}" cannot be set. Give ${id} a modelArg in agents.json.` });
    const mode = node.runtimeMode ?? runtimeMode;
    const modePath = at(node.runtimeMode ? `nodes[${i}].runtimeMode` : `nodes[${i}]`);
    const wanted = config[id].modes?.[mode];
    if (!wanted && mode === "approval-required")
      push(errors, { code: "no_asking_mode", path: modePath, message: `${id} has no asking mode in agents.json (modes["approval-required"]), so approval-required cannot be enforced.` });
    else if (wanted && !found.options?.find((o) => o.id === wanted.option)?.values.includes(wanted.value))
      push(errors, { code: mode === "approval-required" ? "asking_mode_unoffered" : "mode_unoffered", path: modePath, message: `${id} does not offer ${wanted.option}=${wanted.value}, so ${mode} cannot be enforced.` });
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

/** A flow-file model this machine cannot run as written, for the Start dialog to ask what to run it on (SPEC 6). */
export type Ask = { key: string; why: string; steps: string[]; /** The store's saved target for the key, when that target fails. */ saved?: string };

/** The names of the steps that open a session on each model key, subflows included. */
export const stepsByKey = (flowId: string, library: Map<string, Flow>) => {
  const out = new Map<string, string[]>();
  for (const { node, sel } of opening(flowId, library)) out.set(modelKey(sel), [...new Set([...(out.get(modelKey(sel)) ?? []), node.name])]);
  return out;
};

/**
 * The steps a substitution would let run, found without opening a session: no agent answers to the step's instance id,
 * or the agent it names has no command here. A step already mapped is the store's to fix, so it is not asked again;
 * a model the agent does not offer shows only when start opens a session (`checkModels`'s `needs`).
 */
export function substitutionAsks(flowId: string, library: Map<string, Flow>, config: AgentConfig, subs: Substitutions): Ask[] {
  const steps = stepsByKey(flowId, library);
  const asks = new Map<string, Ask>();
  for (const { sel } of opening(flowId, library)) {
    if (!sel || asks.has(modelKey(sel))) continue;
    const key = modelKey(sel);
    const resolved = resolveOne(config, sel, {}, subs);
    const problem = resolved && !resolved.by && Object.hasOwn(config, resolved.agent) ? commandProblem(resolved.agent, config[resolved.agent]) : undefined;
    if (!resolved) asks.set(key, { key, why: `no agent in the agent config (${Object.keys(config).join(", ")}) answers to "${sel.instanceId}"`, steps: steps.get(key) ?? [] });
    else if (problem) asks.set(key, { key, why: `${resolved.agent} cannot run here: ${problem}`, steps: steps.get(key) ?? [] });
  }
  return [...asks.values()];
}

/** Each agent's skills found on this machine: skill name to the folder it is in. A skill is a folder with a SKILL.md. */
// shortcut: reads the folders agents.json lists, not the agent's own settings or plugins; detect through the agent when one reports its skills over ACP.
export function skillsHere(config: AgentConfig, userHome: string, project?: string): Record<string, Map<string, string>> {
  const folder = (f: string) => (f.startsWith("~/") ? join(userHome, f.slice(2)) : isAbsolute(f) ? f : project ? resolve(project, f) : undefined);
  const out: Record<string, Map<string, string>> = {};
  for (const [id, entry] of Object.entries(config)) {
    const found = new Map<string, string>();
    for (const f of entry.skills ?? []) {
      const dir = folder(f);
      let names: string[] = [];
      try {
        names = dir ? readdirSync(dir) : [];
      } catch {}
      for (const name of names) if (!found.has(name) && existsSync(join(dir!, name, "SKILL.md"))) found.set(name, f);
    }
    out[id] = found;
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a prompt names skill `name` as a skill: "the pr-body skill", "skill pr-body", ".../skills/pr-body/", or "/pr-body". */
const namesSkill = (prompt: string, name: string) => {
  const n = escape(name);
  return new RegExp(`(?<![\\w/-])${n}[\`'"]?\\s+skill|\\bskill[\`'":]?\\s+[\`'"]?${n}(?![\\w-])|skills/${n}(?![\\w-])|(?<![\\w./~}-])/${n}(?![\\w/-])`, "i").test(prompt);
};

/**
 * The skill readiness note (SPEC 4): a warning, never an error, for each agent step whose prompt names a skill that
 * some agent here has and the step's own agent does not. Only names found in some skill folder count, and only where
 * the prompt names them as a skill (`namesSkill`), so ordinary words in a prompt do not warn. A step that resolves to no agent is left to the model checks.
 */
export function checkSkills(flowId: string, library: Map<string, Flow>, config: AgentConfig, skills: Record<string, Map<string, string>>, pick: Pick = {}, subs: Substitutions = {}): Issue[] {
  const known = new Set(Object.values(skills).flatMap((found) => [...found.keys()]));
  const warnings: Issue[] = [];
  for (const { flowId: owner, node, sel } of agentNodes(flowId, library)) {
    const agent = resolveOne(config, sel, pick, subs)?.agent;
    if (!agent || !Object.hasOwn(config, agent)) continue;
    const i = library.get(owner)!.nodes.indexOf(node);
    for (const name of known) {
      if (skills[agent]?.has(name) || !namesSkill(node.prompt, name)) continue;
      const where = Object.entries(skills).filter(([, f]) => f.has(name)).map(([id, f]) => `${id} (${f.get(name)})`);
      warnings.push({
        code: "skill_missing",
        path: `${owner === flowId ? "" : `${owner}: `}nodes[${i}].prompt`,
        message: `Step "${node.name}" names the ${name} skill, which ${where.join(" and ")} has but ${agent} does not (it reads ${(config[agent].skills ?? []).join(", ") || "no skill folders"}). The step still runs.`,
      });
    }
  }
  return warnings;
}
