// The ACP backend: one agent process per step session, driven over stdio JSON-RPC (Agent Client Protocol, version 1).
// The step's result comes back through its own submit_output MCP server (submit-mcp.ts), which the agent starts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { AgentBackend, AgentSession, Usage } from "./agent.ts";
import { agentEnv, withWithheldEnvHint } from "./agent-env.ts";
import { peer, RpcError, type Peer } from "./jsonrpc.ts";
import { NOT_REPORTED, type DroppedOption, type MappedOption, type StepRan } from "../model/run.ts";

export { NOT_REPORTED };
import { mapOptions } from "./substitutions.ts";
import { SUBMIT_SERVER, SUBMIT_TOOLS } from "./submit-mcp.ts";
import { BY_RUNNER, permissionDetails } from "../model/permission.ts";

// By this file's own extension: `.ts` from a checkout, `.js` from the built package, which ships no submit-mcp.ts (#174).
export const SUBMIT_MCP = fileURLToPath(new URL(`./submit-mcp${extname(import.meta.url)}`, import.meta.url));
const PROTOCOL_VERSION = 1;
const KILL_GRACE_MS = 2000;
const STDERR_KEEP = 4000;
const DRAIN_MS = 500;

/** A session config option and the value that puts the agent in a state, such as asking before it acts. */
export type ModeSetting = { option: string; value: string };

/**
 * `model` is the step's resolved model: set through the command flag `modelArg` when the agent has one, else through the
 * session's model option. `options` are the flow's model options, mapped by meaning onto the session's. `substitution`
 * says which flow model this one stands in for. `modes` names, per runtime mode, the agent's own setting that goes with
 * it, set at session start; only `approval-required` fails closed without one, any other mode with none keeps the agent's
 * default. In those the runner approves requests itself, so an agent that asks (Claude, Copilot) needs none, while a
 * sandboxed agent runs sandboxed anyway without a setting that lifts it (#114).
 */
export type AcpAgent = {
  id: string;
  command: string[];
  env?: Record<string, string>;
  cancelGrace?: number;
  model?: string;
  modelArg?: string;
  options?: { id: string; value: string | boolean }[];
  substitution?: StepRan["substitution"];
  /** The step's own model the agent does not offer, so it runs on the agent's default (#528); on the model line. */
  fallback?: string;
  /** Flow options the runner dropped before the session, with the reason, listed first on the model line. */
  dropped?: DroppedOption[];
  modes?: Record<string, ModeSetting>;
};

/** How long to wait for the agent's first sign-in report when `auth/status` still answers `unknown`. */
const AUTH_WAIT_MS = 10_000;

/** How to sign each adapter in, by its command; any other agent gets the sign-in methods it lists. */
const SIGN_IN: Record<string, string> = {
  "codex-acp": "sign in with  codex login  (the Codex CLI, or  npx @openai/codex login ; add --device-auth on a machine with no browser), then try again",
};

/** Why the agent cannot run signed out, with the way to sign in. */
const notSignedIn = (agent: AcpAgent, methods: unknown) => {
  const names = (Array.isArray(methods) ? methods : []).map((m) => m?.name).filter((n): n is string => typeof n === "string" && n !== "");
  const how = SIGN_IN[basename(agent.command[0])] ?? `sign ${agent.id} in${names.length ? ` (it offers ${names.join(", ")})` : ""}, then try again`;
  return `${agent.id} is not signed in; ${how}`;
};

/**
 * The agent's sign-in state from ACP `auth/status` (unstable in ACP; codex-acp offers it). codex-acp answers `unknown`
 * until its first read, about 5 ms after `initialize`, then pushes `auth/status_update`, so an `unknown` waits for that
 * push; a push that is still `unknown` waits on. An agent that refuses the request, or never says, opens its session as before.
 */
async function authState(rpc: Peer, reported: { state?: string; next: () => Promise<void> }, signal: AbortSignal) {
  let state: string | undefined;
  try {
    state = (await rpc.request("auth/status", {}))?.state;
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    return undefined;
  }
  // A push that came first is as new as the answer, and one that came after it is newer.
  state = reported.state ?? state;
  const done = new AbortController();
  let waited = false;
  const timer = sleep(AUTH_WAIT_MS, undefined, { signal: AbortSignal.any([signal, done.signal]) }).then(
    () => (waited = true),
    (e) => {
      if (signal.aborted) throw e;
    },
  );
  // The loop below may never race it (a known state, or a caller already aborted) and stops racing it once the wait runs
  // out with the state still unknown, so its rejection needs a handler here.
  timer.catch(() => {});
  try {
    while (state === "unknown" && !waited) {
      await Promise.race([reported.next(), timer]);
      state = reported.state ?? state;
    }
  } finally {
    done.abort();
  }
  return state;
}

/** The transcript's "model" line: what a step asked for, what it ran on and how the flow's options landed. */
export type ModelLine = { kind: "model" } & StepRan;


type PermissionOption = { optionId: string; name?: string; kind?: string };

/** The request in words: the tool call's title and its input, and the details a question shows (#479). */
const describe = (toolCall: any, offers?: string[]) => {
  const input = toolCall?.rawInput === undefined ? "" : JSON.stringify(toolCall.rawInput, null, 2);
  return {
    title: String(toolCall?.title ?? "a tool call"),
    text: input.length > 2000 ? `${input.slice(0, 2000)}...` : input,
    ...(typeof toolCall?.kind === "string" ? { toolKind: toolCall.kind } : {}),
    details: permissionDetails(toolCall, offers),
  };
};

/** The announced tool call with the request's fields over it; `_meta` merges, so the announcement's MCP mark stays. */
const merged = (announced: any, call: any) => ({ ...announced, ...call, _meta: { ...announced?._meta, ...call?._meta } });

/**
 * The runner's own MCP server in this session: its name, the argument names its tools take and the ones they require (the step's
 * result fields), and whether the agent said at `initialize` that it is GitHub Copilot.
 */
type OwnServer = { name: string; keys: readonly string[]; required: readonly string[]; copilot: boolean };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The runner's own tool a permission request is for, or undefined (#273). The request must name a call announced earlier in
 * the turn, offer to allow it, and match one agent's shape exactly; anything else goes to the person.
 */
function ownTool(params: any, announced: any, own: OwnServer | undefined): string | undefined {
  const call = params?.toolCall;
  if (!own || !announced || typeof call?.toolCallId !== "string" || call.toolCallId !== announced.toolCallId) return undefined;
  if (params?._meta?.is_mcp_tool_approval === true) return codexOwnTool(call, announced, own);
  return own.copilot ? copilotOwnTool(call, announced, own) : undefined;
}

/**
 * codex-acp's request for an MCP tool carries only the call's id, and the call's identity is on the `tool_call` it announced
 * earlier in the turn, built from Codex's own MCP call record: `rawInput.server` is the server Codex routed the call to, and the
 * model only writes `rawInput.arguments`. So the identity is read from that announcement alone: an MCP call to the server this
 * session started, for a tool it offers. Any field the request repeats must agree with the announcement.
 */
function codexOwnTool(call: any, announced: any, own: OwnServer): string | undefined {
  const input = announced.rawInput;
  if (announced._meta?.is_mcp_tool_call !== true || input?.server !== own.name || typeof input?.tool !== "string" || !SUBMIT_TOOLS.includes(input.tool)) return undefined;
  for (const key of ["title", "kind", "rawInput"]) if (call[key] !== undefined && !same(call[key], announced[key])) return undefined;
  if (call._meta?.is_mcp_tool_call !== undefined && call._meta.is_mcp_tool_call !== true) return undefined;
  return input.tool;
}

/**
 * The GitHub Copilot agent's request for an MCP tool has no `_meta` (#524). It announces the call titled `<server>-<tool>`,
 * kind "other", with the tool's arguments as `rawInput`, then asks with the bare tool name. A title can be written by the model
 * (a shell call's description), so the call must also be kind "other", and its input must hold every field the step's result
 * requires and no other key than its fields. The request's own fields must agree with the announcement. Only for an agent that
 * said it is Copilot, so another agent's request without `_meta` never takes this path.
 */
function copilotOwnTool(call: any, announced: any, own: OwnServer): string | undefined {
  const prefix = `${own.name}-`;
  const tool = typeof announced.title === "string" && announced.title.startsWith(prefix) ? announced.title.slice(prefix.length) : undefined;
  if (!tool || !SUBMIT_TOOLS.includes(tool) || announced.kind !== "other" || announced._meta !== undefined || call._meta !== undefined) return undefined;
  const input = announced.rawInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const keys = Object.keys(input);
  if (keys.length === 0 || !keys.every((k) => own.keys.includes(k)) || !own.required.every((k) => keys.includes(k))) return undefined;
  if (call.title !== undefined && call.title !== tool && call.title !== announced.title) return undefined;
  if (call.kind !== undefined && call.kind !== "other") return undefined;
  if (call.rawInput !== undefined && !same(call.rawInput, input)) return undefined;
  return tool;
}

type Submitted = { output: unknown; misfit?: string };

const num = (v: unknown) => (typeof v === "number" ? v : 0);

/** A turn's usage from the prompt response's token counts and the latest running cost; either may be missing. */
const usageOf = (u: any, cost: Usage["cost"] | undefined): Usage | undefined => {
  if (!u && !cost) return undefined;
  const out: Usage = { inputTokens: num(u?.inputTokens), outputTokens: num(u?.outputTokens), totalTokens: typeof u?.totalTokens === "number" ? u.totalTokens : num(u?.inputTokens) + num(u?.outputTokens) };
  if (typeof u?.cachedReadTokens === "number") out.cachedReadTokens = u.cachedReadTokens;
  if (typeof u?.cachedWriteTokens === "number") out.cachedWriteTokens = u.cachedWriteTokens;
  if (cost) out.cost = cost;
  return out;
};

/** Continues a session in this new agent process, with `session/resume` where offered and `session/load` (which replays the history) otherwise. */
async function resume(rpc: Peer, caps: any, params: { sessionId: string; cwd: string; mcpServers: unknown[] }, onUpdate: (u: { kind: string } & Record<string, unknown>) => void) {
  const method = caps?.sessionCapabilities?.resume ? "session/resume" : caps?.loadSession ? "session/load" : undefined;
  if (!method) throw new Error("the agent can neither resume nor load a session");
  // Before the request, so a replayed history follows its marker in the transcript.
  onUpdate({ kind: "resuming", sessionId: params.sessionId, method });
  return { sessionId: params.sessionId, ...(await rpc.request(method, params)) };
}

type ConfigOption = { id?: string; category?: string; currentValue?: unknown; options?: { value?: unknown; options?: { value?: unknown }[] }[] };

const optionsOf = (configOptions: unknown) => (Array.isArray(configOptions) ? (configOptions as ConfigOption[]) : []);
// A select option's values can come in groups.
const valuesOf = (option: ConfigOption) => (option.options ?? []).flatMap((o) => o.options ?? [o]).map((o) => String(o.value));

/** Sets a session config option; returns the options as the agent reports them after, or undefined when it reports none. */
async function setOption(rpc: Peer, sessionId: string, option: ConfigOption, value: string) {
  const res = await rpc.request("session/set_config_option", { sessionId, configId: option.id, value });
  return Array.isArray(res?.configOptions) ? optionsOf(res.configOptions) : undefined;
}

export const modelOption = <T extends { id?: string; category?: string }>(options: T[]) => options.find((c) => c.id === "model" || c.category === "model");

/** Why a model cannot run on the agent, with the way out: a run keeps the models it started with, so only a new run helps. */
export const modelMisfit = (agent: string, model: string, offered: string[]) =>
  `${agent} does not offer model ${model}; it offers ${offered.join(", ")}. A run keeps the models it started with, so start a new run, for example with --agent ${agent} --model ${offered.find((v) => v !== "default") ?? offered[0]}`;

const MISFIT = Symbol("model misfit");
export const isModelMisfit = (e: unknown) => !!e && typeof e === "object" && MISFIT in e;

/**
 * Sets the step's model, the flow's options mapped by meaning and the agent's mode for the runtime mode, then
 * journals what the agent reports: one "model" line per session, a step on the agent's default model included.
 * A missing model option fails the step, except on a resumed session, which keeps the model its first process set.
 * An option the session lacks, or one it refuses, is dropped and listed on that line.
 * The agent's mode fails closed: one configured that the session does not offer or confirm fails the step before its first prompt,
 * and so does approval-required with none configured. Any other runtime mode with none keeps the agent's default.
 */
async function configure(rpc: Peer, agent: AcpAgent, o: { earlier?: string; runtimeMode: string; onUpdate: (u: { kind: string } & Record<string, unknown>) => void }, sessionId: string, configOptions: unknown) {
  let options = optionsOf(configOptions);
  let via = "the agent's default";
  if (agent.model) {
    const option = modelOption(options);
    if (agent.modelArg) via = `command flag ${agent.modelArg}`;
    else if (!option?.id && o.earlier) via = "kept from the resumed session";
    else if (!option?.id) throw new Error(`${agent.id} offers no model option, so model ${agent.model} cannot be set; give the agent a modelArg in agents.json`);
    else if (!valuesOf(option).includes(agent.model)) throw Object.assign(new Error(modelMisfit(agent.id, agent.model, valuesOf(option))), { [MISFIT]: true });
    else {
      // An agent that reports no options back leaves the model unconfirmed, so the transcript says "not reported".
      options = (await setOption(rpc, sessionId, option, agent.model)) ?? options.filter((c) => c !== option);
      via = "session model option";
    }
  }
  // After the model, since the options a session offers can depend on it.
  // The model, mode and permission options are the runner's, so a flow option never undoes them, approval-required's asking mode least of all.
  const reserved = new Set(
    [modelOption(options)?.id, ...options.filter((c) => c.category === "mode" || c.category === "permissions").map((c) => c.id), ...Object.values(agent.modes ?? {}).map((m) => m.option)].filter(
      (id): id is string => !!id,
    ),
  );
  const { set, dropped: refused } = mapOptions(agent.options, options.flatMap((c) => (c.id ? [{ id: c.id, values: valuesOf(c) }] : [])), agent.id, reserved);
  const dropped = [...(agent.dropped ?? []), ...refused];
  const applied: MappedOption[] = [];
  for (const m of set) {
    try {
      options = (await setOption(rpc, sessionId, options.find((c) => c.id === m.id)!, m.value)) ?? options;
      applied.push(m);
    } catch (e) {
      // Only the agent's refusal drops the option; a session that died or was aborted fails the step with its own cause.
      if (!(e instanceof RpcError)) throw e;
      dropped.push({ id: m.from ?? m.id, value: m.value, why: `${agent.id} refused ${m.id}=${m.value}: ${e.message.slice(0, 200)}` });
    }
  }
  // An agent that reports no model (Copilot) leaves only what was asked for.
  const reported = modelOption(options)?.currentValue;
  const line: ModelLine = {
    kind: "model",
    agent: agent.id,
    requested: agent.model ?? null,
    via,
    reported: reported === undefined ? NOT_REPORTED : String(reported),
    ...(agent.substitution ? { substitution: agent.substitution } : {}),
    ...(agent.fallback ? { fallback: agent.fallback } : {}),
    ...(applied.length ? { options: applied } : {}),
    ...(dropped.length ? { dropped } : {}),
  };
  o.onUpdate(line);
  const wanted = agent.modes?.[o.runtimeMode];
  if (!wanted && o.runtimeMode === "approval-required")
    throw new Error(`${agent.id} has no asking mode in agents.json (modes["approval-required"]), so approval-required cannot be enforced; the step did not start`);
  if (wanted) {
    const option = options.find((c) => c.id === wanted.option);
    if (!option || !valuesOf(option).includes(wanted.value))
      throw new Error(`${agent.id} does not offer ${wanted.option}=${wanted.value}${o.earlier ? " on the resumed session" : ""}, so ${o.runtimeMode} cannot be enforced; the step did not start`);
    // Fails closed unless the agent reports the value back: one that ignores the request would keep its own default (#114).
    const after = await setOption(rpc, sessionId, option, wanted.value);
    const now = after?.find((c) => c.id === wanted.option)?.currentValue;
    if (now !== wanted.value)
      throw new Error(
        `${agent.id} did not confirm ${wanted.option}=${wanted.value} (it reports ${after ? `${wanted.option}=${now ?? "nothing"}` : "no options"}), so ${o.runtimeMode} cannot be enforced; the step did not start`,
      );
    options = after!;
  }
  const state = Object.fromEntries(options.filter((c) => c.id && (c.category === "mode" || c.category === "permissions" || c.id === wanted?.option)).map((c) => [c.id, c.currentValue ?? null]));
  o.onUpdate({ kind: "mode", agent: agent.id, runtimeMode: o.runtimeMode, ...(wanted ? { set: wanted } : {}), agentMode: state });
  return options;
}

export function acpBackend(agent: AcpAgent): AgentBackend {
  return {
    id: agent.id,
    folders: true,
    ...(agent.cancelGrace !== undefined ? { cancelGrace: agent.cancelGrace } : {}),
    open: async (o, signal) => {
      const { cwd } = o;
      // A crash resume or a continued step.
      const earlier = o.resume ?? o.continueThread;
      // shortcut: a result the agent submitted before its runner died is not carried over, so a resumed session submits again; read the dead runner's results file on resume if agents balk.
      const dir = mkdtempSync(join(tmpdir(), "agentflows-acp-"));
      const results = join(dir, "results.jsonl");
      writeFileSync(results, "");
      const [command, ...args] = agent.command;
      if (agent.model && agent.modelArg) args.push(agent.modelArg, agent.model);
      const env = agentEnv(agent.env);
      // Its own process group, so closing the session also ends the MCP server and any tool the agent started.
      const child = spawn(command, args, { cwd, detached: true, stdio: ["pipe", "pipe", "pipe"], env });
      if (child.pid) o.group?.started(child.pid, dir);
      let stderr = "";
      child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-STDERR_KEEP)));
      const exited = once(child, "exit").catch(() => {});
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, sig);
        } catch {}
      };
      let turn: { reply: string; signal: AbortSignal; cut?: string } | undefined;
      let lastCost: Usage["cost"] | undefined;
      // The tool calls the agent announced in the current turn and has not finished, by id, so a permission request naming only an id
      // can be matched to its tool. Emptied when a turn starts and ends, and when the session closes, so no call outlives its turn.
      const calls = new Map<string, any>();
      // Set once the runner starts its own MCP server for this session.
      let ownServer: OwnServer | undefined;
      // The latest auth/status_update, and a promise of the next one.
      let pushed = () => {};
      let nextPush = new Promise<void>((r) => (pushed = r));
      const auth = { state: undefined as string | undefined, next: () => nextPush };
      const rpc = peer(child.stdout, child.stdin, {
        notification: (method, params) => {
          if (method === "auth/status_update" && typeof params?.state === "string") {
            auth.state = params.state;
            pushed();
            nextPush = new Promise<void>((r) => (pushed = r));
          }
          if (method !== "session/update") return;
          // A tool call's own `kind` is kept as toolKind, since `kind` names the update in the transcript.
          const { sessionUpdate, kind: toolKind, ...rest } = params?.update ?? {};
          o.onUpdate({ kind: String(sessionUpdate), ...rest, ...(toolKind !== undefined ? { toolKind } : {}) });
          // Only a `tool_call` announcement sets a call's identity. A `tool_call_update` can only finish a call it names, so one for an
          // id never announced creates nothing. A replayed history comes outside a turn and is not kept.
          if (turn && typeof rest.toolCallId === "string") {
            const finished = rest.status === "completed" || rest.status === "failed";
            if (sessionUpdate === "tool_call" && !finished) calls.set(rest.toolCallId, { ...params.update });
            else if ((sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") && finished) calls.delete(rest.toolCallId);
          }
          if (sessionUpdate === "agent_message_chunk" && rest.content?.type === "text" && turn) turn.reply += rest.content.text;
          if (sessionUpdate === "usage_update" && typeof rest.cost?.amount === "number") lastCost = { amount: rest.cost.amount, currency: String(rest.cost.currency ?? "USD") };
        },
        // Permission requests go to the step's policy; any other request (files, terminals) is refused.
        request: async (method, params) => {
          if (method !== "session/request_permission") {
            o.onUpdate({ kind: "agent_request_refused", method });
            throw new RpcError(-32601, `agentflows does not support ${method}`);
          }
          const options: PermissionOption[] = Array.isArray(params?.options) ? params.options : [];
          o.onUpdate({ kind: "permission_requested", toolCall: params?.toolCall ?? null, options });
          // Outside a turn, or once the turn is cancelled, the answer is cancelled, as ACP asks.
          if (!turn || turn.signal.aborted) return { outcome: { outcome: "cancelled" } };
          const id = params?.toolCall?.toolCallId;
          const announced = typeof id === "string" ? calls.get(id) : undefined;
          // Fails closed: a request that offers no option to allow it goes the usual way, so the runner never journals an allow it can't give.
          const own = options.some((op) => op.kind === "allow_once" || op.kind === "allow_always") ? ownTool(params, announced, ownServer) : undefined;
          let allowed: boolean;
          if (own) {
            // The runner's own tool (submit_output) is how the step hands back its result, so asking a person about it would only stall the step (#273).
            allowed = true;
            o.onUpdate({ kind: "permission_answered", title: `${ownServer!.name}: ${own}`, text: "", allowed, by: BY_RUNNER });
          } else {
            try {
              // The person sees the announced call's title and input (an MCP call's server and tool), with the request's own fields over them.
              ({ allowed } = await o.permission(describe(merged(announced, params?.toolCall), options.flatMap((op) => (op.kind ? [op.kind] : []))), turn.signal));
            } catch {
              return { outcome: { outcome: "cancelled" } };
            }
          }
          // Allow-once first, "approve for this step" included: the runner keeps that approval itself (#478), because an agent's
          // allow-always can outlast the step (Claude saves it as a rule in the project's .claude/settings.local.json).
          const kinds = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
          const pick = kinds.map((k) => options.find((op) => op.kind === k)).find(Boolean);
          if (pick) return { outcome: { outcome: "selected", optionId: pick.optionId } };
          // ACP has no way to answer one request other than its options; "cancelled" ends the whole turn, so the step's failure says why.
          const { title } = describe(merged(announced, params?.toolCall));
          turn.cut = allowed
            ? `the agent asked to approve "${title}" but offered no option to allow it, so its turn was cancelled`
            : `the request "${title}" was denied and the agent offered no option to deny only that request, so its turn was cancelled`;
          o.onUpdate({ kind: "permission_unanswerable", title, allowed, options });
          return { outcome: { outcome: "cancelled" } };
        },
      });
      child.on("error", (e) => rpc.fail(e));
      // `exit` can come before the last stdout lines are read, so pending requests fail once stdout ends. Not on `close`,
      // which also waits for stderr, and a tool the agent left running can hold that open.
      child.on("exit", async (code, sig) => {
        await Promise.race([once(child.stdout, "end").catch(() => {}), sleep(DRAIN_MS)]);
        rpc.fail(new Error(`the agent exited (${sig ?? `code ${code}`})${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : ""}`));
      });
      child.stdin.on("error", () => {});
      const close = async () => {
        calls.clear();
        child.stdin.end();
        killGroup("SIGTERM");
        const timer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
        await exited;
        clearTimeout(timer);
        // The leader can exit on SIGTERM while a tool it started ignores it; the rest of the group goes now.
        killGroup("SIGKILL");
        if (child.pid) o.group?.ended(child.pid);
        rmSync(dir, { recursive: true, force: true });
      };
      const onAbort = () => void close();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const init = await rpc.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "agentflows", version: "1" },
        });
        if (init?.protocolVersion !== PROTOCOL_VERSION) throw new Error(`the agent speaks ACP version ${init?.protocolVersion}, agentflows speaks ${PROTOCOL_VERSION}`);
        o.onUpdate({ kind: "agent", info: init.agentInfo ?? null });
        // Before the session, so a signed-out agent says so instead of failing to open one (#117).
        // codex-acp signs in at session open when DEFAULT_AUTH_REQUEST is set, so it reports unauthenticated until then.
        // Read from the env the agent got: one set only in the server's shell never reaches it (#244).
        if (init.agentCapabilities?.auth?.status && !env.DEFAULT_AUTH_REQUEST) {
          if ((await authState(rpc, auth, signal)) === "unauthenticated") throw new Error(notSignedIn(agent, init.authMethods));
        }
        const mcpServers = [];
        if (o.outputSchema) {
          const schemaFile = join(dir, "schema.json");
          writeFileSync(schemaFile, JSON.stringify(o.outputSchema));
          mcpServers.push({ name: SUBMIT_SERVER, command: process.execPath, args: [SUBMIT_MCP, schemaFile, results], env: [] });
          const schema = o.outputSchema as { properties?: object; required?: string[] };
          ownServer = { name: SUBMIT_SERVER, keys: Object.keys(schema.properties ?? {}), required: schema.required ?? [], copilot: init.agentInfo?.name === "Copilot" };
        }
        const opened = earlier
          ? await resume(rpc, init.agentCapabilities, { sessionId: earlier, cwd, mcpServers }, o.onUpdate)
          : await rpc.request("session/new", { cwd, mcpServers });
        const sessionId: string = opened.sessionId;
        const options = await configure(rpc, agent, { ...o, ...(earlier ? { earlier } : {}) }, sessionId, opened.configOptions);
        // A replayed usage_update belongs to the earlier process, not to the first resumed turn.
        lastCost = undefined;
        let seen = 0;
        const session: AgentSession = {
          id: sessionId,
          options: options.flatMap((c) => (c.id ? [{ id: c.id, ...(c.category ? { category: c.category } : {}), values: valuesOf(c) }] : [])),
          prompt: async (text, promptSignal) => {
            turn = { reply: "", signal: promptSignal };
            calls.clear();
            // An abort asks the agent to stop; the turn still ends with a response, which may carry a late result.
            const stop = () => {
              o.onUpdate({ kind: "cancel_sent", reason: promptSignal.reason });
              rpc.notify("session/cancel", { sessionId });
            };
            const costBefore = lastCost;
            try {
              const pending = rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
              if (promptSignal.aborted) stop();
              else promptSignal.addEventListener("abort", stop, { once: true });
              const res = await pending.catch((e) => {
                // A failed turn still reports the cost the agent told us about during it.
                const usage = lastCost !== costBefore ? usageOf(undefined, lastCost) : undefined;
                const err = withWithheldEnvHint(e, agent.id, agent.env, false);
                throw usage && err instanceof Error ? Object.assign(err, { usage }) : err;
              });
              const lines = readFileSync(results, "utf8").split("\n").filter(Boolean).map((l): Submitted => JSON.parse(l));
              const fresh = lines.slice(seen);
              seen = lines.length;
              for (const s of fresh) o.onUpdate({ kind: "submitted", ...s });
              // The last accepted result wins; with none accepted, the last rejected one lets the runner name the misfit.
              const pick = fresh.findLast((s) => !s.misfit) ?? fresh.at(-1);
              const usage = usageOf(res?.usage, lastCost);
              return { stopReason: String(res?.stopReason), reply: turn.reply, ...(pick ? { output: pick.output } : {}), ...(usage ? { usage } : {}), ...(turn.cut ? { cutShort: turn.cut } : {}) };
            } finally {
              promptSignal.removeEventListener("abort", stop);
              turn = undefined;
              calls.clear();
            }
          },
          close: async () => {
            signal.removeEventListener("abort", onAbort);
            await close();
          },
        };
        return session;
      } catch (e) {
        await close();
        throw signal.aborted ? new Error(`opening the session was aborted: ${signal.reason}`) : withWithheldEnvHint(e, agent.id, agent.env, true);
      }
    },
  };
}
