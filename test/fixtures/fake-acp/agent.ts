// A fake ACP agent for tests: speaks ACP over stdio, starts the MCP servers it is given and follows a scenario file.
// Usage: node agent.ts <scenario.json>. It spends no tokens and calls no real agent.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { peer, RpcError, type Peer } from "../../../src/runner/jsonrpc.ts";

/** What the fake does on one prompt. The last turn of a session repeats. */
export type Turn = {
  /** Text sent as agent_message_chunk updates. */
  say?: string;
  /** Milliseconds the turn works before its permissions, so a test knows the step's clock has run at least this long. */
  workMs?: number;
  /** Arguments for one submit_output call each, in order. */
  submit?: unknown[];
  /** Token counts returned on the prompt response. */
  usage?: { inputTokens: number; outputTokens: number; cachedReadTokens?: number; cachedWriteTokens?: number; totalTokens: number };
  /** The session's running cost, sent as a usage_update. */
  cost?: number;
  stopReason?: string;
  /** Exit with code 1 after the turn's updates, leaving the prompt unanswered. */
  crash?: boolean;
  /** Answer the prompt with a JSON-RPC error carrying this message. */
  fail?: string;
  /** Start a child in the agent's group that ignores SIGTERM. */
  stubborn?: boolean;
  /**
   * Leave the prompt unanswered until the agent is killed, the first time any process of the scenario gets here; later visits play the turn.
   * Once the state is saved, the fake logs { hanging: <session script>#<turn> }, so a test can wait for that before killing the runner.
   */
  hang?: boolean;
  /** Like `fail`, only the first time any process of the scenario gets here; later visits play the turn. */
  failOnce?: string;
  /**
   * Ask the client for permission, one request after the other, after `say`; each outcome is logged as { permission }.
   * `mcp` asks as codex-acp 2.13.0 does for an MCP tool: it announces a `tool_call` naming the server and tool, then sends a
   * request whose tool call carries only that call's id. `announce: false` skips the announcement and puts the call's identity
   * in the request instead, and `announce: "update"` sends it as a `tool_call_update` for an id never announced; `forge` names
   * another server and tool in the request's own `rawInput`; `toolCallId` sets the id. `announced` asks as the GitHub Copilot
   * agent does for an MCP tool (#524): it first announces a `tool_call` with these fields and no `_meta`, then sends a plain
   * request with `title`, `kind` and `rawInput`, also without `_meta`.
   */
  permission?: {
    title: string;
    kind?: string;
    rawInput?: unknown;
    mcp?: { server: string; tool: string };
    announce?: false | "update";
    forge?: { server: string; tool: string };
    announced?: { title: string; kind?: string; rawInput?: unknown; _meta?: unknown };
    /** `_meta` on the request's tool call, for the `announced` shape. */
    callMeta?: unknown;
    toolCallId?: string;
    options?: { optionId: string; name: string; kind: string }[];
  }[];
  /** Send the client a request of this method (one it does not support); the answer is logged as { request, error }. */
  request?: string;
  /**
   * Wait for session/cancel after the permissions, then do the rest of the turn (submit, usage, cost) as a late result
   * and end with `stopReason`, by default "cancelled". "ignore-cancel" never ends the turn.
   */
  waitForCancel?: true | "ignore-cancel";
};

/** What the runner should end with on a one-step run of the scenario; the contract tests (#24) check real agents against it. */
export type Expect = { status: "completed" | "failed"; prompts: number; correction?: "misfit" | "no-result"; totalTokens?: number; cost?: number };

/**
 * One session's behaviour, chosen by the first prompt that matches `match` (a regular expression); no `match` takes any.
 * `brief` is the step's prompt on a one-step run; `turns` drive the fake only, since a real agent cannot follow them.
 * `fakeOnly` says why the contract tests leave a scenario out.
 */
export type SessionScript = { name: string; about?: string; match?: string; brief?: string; expect?: Expect; turns: Turn[]; fakeOnly?: string };

/** A flow run on the fake: its input, the ending it should reach, and a session per agent step matched by prompt. */
export type FlowScript = { input: Record<string, string>; ending: string; sessions: SessionScript[] };

/** The setting that makes the fake "ask"; a backend for the fake names it so approval-required can be enforced. */
export const FAKE_MODES = { "approval-required": { option: "mode", value: "ask" } };

/**
 * Sessions offer a `mode` option (`auto`, `ask`) unless `modes` is false. `models` makes them offer a model option with
 * these values, and `options` adds select options by id with their values. Setting an option, and any command arguments after the scenario file, are logged as { <option>: value } and { args }.
 * `setConfig` makes setting an option misbehave: "no-options" applies it but answers {}, "ignore" keeps the old value.
 * `log` names a file that gets one JSON line per prompt received and one per process started ({ pid }), so a test can
 * check that none outlives its session, and { hanging } once a `hang` turn has saved its state. `state` names a file that keeps every session, so a new fake process can
 * continue one; `continues` says how it offers that (`resume` or `load`; none by default).
 * `auth` makes the fake offer `auth/status` as codex-acp does: it answers `answer` (by default "unknown") and, with
 * `push`, sends each state as `auth/status_update` just after `initialize`, 5 ms apart. `methods` are the sign-in methods it lists.
 */
export type Scenario = {
  log?: string;
  state?: string;
  continues?: "resume" | "load";
  sessions: SessionScript[];
  flows?: Record<string, FlowScript>;
  models?: string[];
  options?: Record<string, string[]>;
  modes?: false;
  setConfig?: "no-options" | "ignore";
  auth?: { answer?: string; push?: string[]; methods?: string[] };
  /** The name the agent gives in `initialize`'s agentInfo; "fake-acp" by default. */
  agentName?: string;
};

type Session = { id: string; cwd: string; tools: Map<string, Peer>; script?: SessionScript; turns: number; cancelled?: () => void; cancelSeen?: boolean; prompts: string[] };
type Saved = { sessions: Record<string, { cwd: string; script?: string; turns: number; prompts: string[] }>; once: string[] };

const ALLOW_REJECT = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

if (import.meta.main) {
  const scenario: Scenario = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const sessions = new Map<string, Session>();
  let n = 0;
  const logPid = (pid: number | undefined) => scenario.log && pid && appendFileSync(scenario.log, JSON.stringify({ pid }) + "\n");
  logPid(process.pid);
  if (scenario.log && process.argv.length > 3) appendFileSync(scenario.log, JSON.stringify({ args: process.argv.slice(3) }) + "\n");
  const select = (id: string, category: string, values: string[]) => ({ id, name: id, category, type: "select", currentValue: values[0], options: values.map((value) => ({ value, name: value })) });
  const configOptions = [...(scenario.modes === false ? [] : [select("mode", "mode", ["auto", "ask"])]), ...(scenario.models ? [select("model", "model", scenario.models)] : []), ...Object.entries(scenario.options ?? {}).map(([id, values]) => select(id, id, values))];
  const saved = (): Saved => (scenario.state && existsSync(scenario.state) ? JSON.parse(readFileSync(scenario.state, "utf8")) : { sessions: {}, once: [] });
  const save = (change: (s: Saved) => void) => {
    if (!scenario.state) return;
    const s = saved();
    change(s);
    // Write a temp file beside it, then rename it over the state file: rename is atomic, so a reader (the test, or the
    // next fake) never sees it empty or half written, even when this process is killed mid-write.
    const tmp = `${scenario.state}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, scenario.state);
  };
  const keep = (s: Session) => save((all) => (all.sessions[s.id] = { cwd: s.cwd, script: s.script?.name, turns: s.turns, prompts: s.prompts }));

  const startMcp = async (server: { name: string; command: string; args: string[]; env?: { name: string; value: string }[] }, cwd: string) => {
    const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])) };
    const child = spawn(server.command, server.args, { cwd, stdio: ["pipe", "pipe", "inherit"], env });
    logPid(child.pid);
    const mcp = peer(child.stdout, child.stdin);
    child.on("exit", () => mcp.fail(new Error(`MCP server ${server.name} exited`)));
    await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-acp", version: "0" } });
    mcp.notify("notifications/initialized");
    const { tools } = await mcp.request("tools/list");
    return tools.map((t: { name: string }) => [t.name, mcp] as const);
  };

  const logLine = (line: object) => scenario.log && appendFileSync(scenario.log, JSON.stringify(line) + "\n");
  const acp: Peer = peer(process.stdin, process.stdout, {
    notification: (method, params) => {
      if (method !== "session/cancel") return;
      logLine({ cancel: params.sessionId });
      const s = sessions.get(params.sessionId);
      if (s) s.cancelled ? s.cancelled() : (s.cancelSeen = true);
    },
    request: async (method, params) => {
      if (method === "initialize") {
        (scenario.auth?.push ?? []).forEach((state, i) => setTimeout(() => acp.notify("auth/status_update", { state }), 5 * (i + 1)));
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: scenario.continues === "load",
            mcpCapabilities: {},
            sessionCapabilities: scenario.continues === "resume" ? { resume: {} } : {},
            ...(scenario.auth ? { auth: { status: {} } } : {}),
          },
          agentInfo: { name: scenario.agentName ?? "fake-acp", version: "0" },
          authMethods: (scenario.auth?.methods ?? []).map((name) => ({ id: name, name })),
        };
      }
      if (method === "auth/status" && scenario.auth) {
        logLine({ auth: "status" });
        return { state: scenario.auth.answer ?? "unknown" };
      }
      const tools = async () => new Map<string, Peer>((await Promise.all((params.mcpServers ?? []).map((s: never) => startMcp(s, params.cwd)))).flat());
      if (method === "session/new") {
        const id = `fake-${process.pid}-${++n}`;
        const s: Session = { id, cwd: params.cwd, tools: await tools(), turns: 0, prompts: [] };
        sessions.set(id, s);
        keep(s);
        return { sessionId: id, configOptions };
      }
      if ((method === "session/resume" && scenario.continues === "resume") || (method === "session/load" && scenario.continues === "load")) {
        const old = saved().sessions[params.sessionId];
        if (!old) throw new RpcError(-32002, `session not found: ${params.sessionId}`);
        const s: Session = { id: params.sessionId, cwd: params.cwd, tools: await tools(), script: scenario.sessions.find((x) => x.name === old.script), turns: old.turns, prompts: old.prompts };
        sessions.set(s.id, s);
        // session/load replays the conversation before it answers; session/resume does not.
        if (method === "session/load") for (const text of s.prompts) update(s.id, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        return { configOptions };
      }
      if (method === "session/set_config_option") {
        const option = configOptions.find((c) => c.id === params.configId);
        if (!option || !option.options.some((o) => o.value === params.value)) throw new RpcError(-32602, `no ${params.configId}=${params.value}`);
        if (scenario.setConfig !== "ignore") option.currentValue = params.value;
        if (scenario.log) appendFileSync(scenario.log, JSON.stringify({ [params.configId]: params.value }) + "\n");
        return scenario.setConfig === "no-options" ? {} : { configOptions };
      }
      if (method === "session/prompt") return prompt(params);
      throw new RpcError(-32601, `method not found: ${method}`);
    },
  });

  const update = (sessionId: string, u: Record<string, unknown>) => acp.notify("session/update", { sessionId, update: u });

  async function prompt(params: { sessionId: string; prompt: { type: string; text?: string }[] }) {
    const s = sessions.get(params.sessionId);
    if (!s) throw new RpcError(-32602, `unknown session ${params.sessionId}`);
    const text = params.prompt.map((b) => b.text ?? "").join("");
    if (scenario.log) appendFileSync(scenario.log, JSON.stringify({ sessionId: s.id, text }) + "\n");
    s.script ??= scenario.sessions.find((x) => !x.match || new RegExp(x.match).test(text));
    if (!s.script) throw new RpcError(-32603, `no scenario session matches the prompt: ${text.slice(0, 200)}`);
    const at = Math.min(s.turns++, s.script.turns.length - 1);
    const turn = s.script.turns[at];
    s.prompts.push(text);
    keep(s);
    const onceKey = `${s.script.name}#${at}`;
    const first = (turn.hang || turn.failOnce) && !saved().once.includes(onceKey);
    if (first) save((all) => all.once.push(onceKey));
    if (first && turn.hang) {
      // Logged after the last state write, so a test that changes the state file once it sees this line is not undone by
      // a write still on its way (#562).
      logLine({ hanging: onceKey });
      return new Promise(() => {});
    }
    s.cancelSeen = false;
    if (turn.stubborn) {
      const child = spawn("sh", ["-c", 'trap "" TERM; echo ready; exec sleep 30'], { stdio: ["ignore", "pipe", "ignore"] });
      logPid(child.pid);
      await once(child.stdout, "data");
    }
    if (turn.say) update(s.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: turn.say } });
    if (turn.workMs) await new Promise((r) => setTimeout(r, turn.workMs));
    for (const [i, p] of (turn.permission ?? []).entries()) {
      const toolCallId = p.toolCallId ?? `perm-${s.turns}-${i}`;
      const kind = p.kind ?? "execute";
      const mcpCall = p.mcp && { _meta: { is_mcp_tool_call: true }, toolCallId, title: p.title, kind, rawInput: { server: p.mcp.server, tool: p.mcp.tool, arguments: p.rawInput } };
      if (p.announced) update(s.id, { sessionUpdate: p.announce === "update" ? "tool_call_update" : "tool_call", toolCallId, status: "pending", ...p.announced });
      if (mcpCall && p.announce !== false) update(s.id, { sessionUpdate: p.announce === "update" ? "tool_call_update" : "tool_call", ...mcpCall, status: "in_progress" });
      const toolCall = !mcpCall
        ? { toolCallId, title: p.title, kind, status: "pending", rawInput: p.rawInput, ...(p.callMeta ? { _meta: p.callMeta } : {}) }
        : p.announce === false
          ? { ...mcpCall, status: "pending" }
          : { toolCallId, kind, status: "pending", ...(p.forge ? { rawInput: { ...p.forge, arguments: p.rawInput } } : {}) };
      const res = await acp.request("session/request_permission", { sessionId: s.id, toolCall, options: p.options ?? ALLOW_REJECT, ...(p.mcp ? { _meta: { is_mcp_tool_approval: true } } : {}) });
      logLine({ permission: res.outcome });
    }
    if (turn.request) logLine({ request: turn.request, error: await acp.request(turn.request, { sessionId: s.id }).then(() => null, (e: Error) => e.message) });
    if (turn.waitForCancel === "ignore-cancel" || (turn.waitForCancel && !s.cancelSeen)) {
      await new Promise<void>((resolve) => (s.cancelled = turn.waitForCancel === true ? resolve : () => {}));
      s.cancelled = undefined;
    }
    for (const [i, args] of (turn.submit ?? []).entries()) {
      const toolCallId = `call-${s.turns}-${i}`;
      update(s.id, { sessionUpdate: "tool_call", toolCallId, title: "submit_output", kind: "other", status: "pending", rawInput: args });
      const mcp = s.tools.get("submit_output");
      const res = mcp ? await mcp.request("tools/call", { name: "submit_output", arguments: args }) : { isError: true, content: [{ type: "text", text: "no submit_output tool" }] };
      update(s.id, { sessionUpdate: "tool_call_update", toolCallId, status: res.isError ? "failed" : "completed", content: res.content.map((c: unknown) => ({ type: "content", content: c })) });
    }
    if (turn.cost !== undefined) update(s.id, { sessionUpdate: "usage_update", used: turn.usage?.totalTokens ?? 0, size: 200000, cost: { amount: turn.cost, currency: "USD" } });
    if (turn.crash) {
      process.stderr.write("fake agent crashed");
      setTimeout(() => process.exit(1), 50);
      return new Promise(() => {});
    }
    if (turn.fail) throw new RpcError(-32000, turn.fail);
    if (first && turn.failOnce) throw new RpcError(-32000, turn.failOnce);
    return { stopReason: turn.stopReason ?? (turn.waitForCancel ? "cancelled" : "end_turn"), ...(turn.usage ? { usage: turn.usage } : {}) };
  }
}
