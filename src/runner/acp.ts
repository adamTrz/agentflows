// The ACP backend: one agent process per step session, driven over stdio JSON-RPC (Agent Client Protocol, version 1).
// The step's result comes back through its own submit_output MCP server (submit-mcp.ts), which the agent starts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { AgentBackend, AgentSession, Usage } from "./agent.ts";
import { peer, RpcError, type Peer } from "./jsonrpc.ts";

const SUBMIT_MCP = fileURLToPath(new URL("./submit-mcp.ts", import.meta.url));
const PROTOCOL_VERSION = 1;
const KILL_GRACE_MS = 2000;
const STDERR_KEEP = 4000;
const DRAIN_MS = 500;

export type AcpAgent = { id: string; command: string[]; env?: Record<string, string> };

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
  await rpc.request(method, params);
  return params.sessionId;
}

export function acpBackend(agent: AcpAgent): AgentBackend {
  return {
    id: agent.id,
    open: async (o, signal) => {
      // shortcut: a node with continueThreadOf fails on ACP agents, until #26 continues the session through resume or load.
      if (o.continueThread) throw new Error(`continuing another step's session is not built for ACP agents yet (#26)`);
      // shortcut: the model, workspace and runtime mode options are not applied, until #38 (models), #26 (workspaces) and #35 (permissions).
      const cwd = typeof o.options.project === "string" ? o.options.project : process.cwd();
      // shortcut: a result the agent submitted before its runner died is not carried over, so a resumed session submits again; read the dead runner's results file on resume if agents balk.
      const dir = mkdtempSync(join(tmpdir(), "agentflows-acp-"));
      const results = join(dir, "results.jsonl");
      writeFileSync(results, "");
      const [command, ...args] = agent.command;
      // Its own process group, so closing the session also ends the MCP server and any tool the agent started.
      const child = spawn(command, args, { cwd, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...agent.env } });
      if (child.pid) o.group?.started(child.pid, dir);
      let stderr = "";
      child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-STDERR_KEEP)));
      const exited = once(child, "exit").catch(() => {});
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, sig);
        } catch {}
      };
      let turn: { reply: string; cost?: Usage["cost"] } | undefined;
      let lastCost: Usage["cost"] | undefined;
      const rpc = peer(child.stdout, child.stdin, {
        notification: (method, params) => {
          if (method !== "session/update") return;
          // A tool call's own `kind` is kept as toolKind, since `kind` names the update in the transcript.
          const { sessionUpdate, kind: toolKind, ...rest } = params?.update ?? {};
          o.onUpdate({ kind: String(sessionUpdate), ...rest, ...(toolKind !== undefined ? { toolKind } : {}) });
          if (sessionUpdate === "agent_message_chunk" && rest.content?.type === "text" && turn) turn.reply += rest.content.text;
          if (sessionUpdate === "usage_update" && typeof rest.cost?.amount === "number") lastCost = { amount: rest.cost.amount, currency: String(rest.cost.currency ?? "USD") };
        },
        // shortcut: every agent request is refused, permission requests included, until #35 adds the permission policy.
        request: (method) => {
          o.onUpdate({ kind: "agent_request_refused", method });
          throw new RpcError(-32601, `agentflows does not support ${method} yet`);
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
        const mcpServers = [];
        if (o.outputSchema) {
          const schemaFile = join(dir, "schema.json");
          writeFileSync(schemaFile, JSON.stringify(o.outputSchema));
          mcpServers.push({ name: "agentflows", command: process.execPath, args: [SUBMIT_MCP, schemaFile, results], env: [] });
        }
        const sessionId: string = o.resume
          ? await resume(rpc, init.agentCapabilities, { sessionId: o.resume, cwd, mcpServers }, o.onUpdate)
          : (await rpc.request("session/new", { cwd, mcpServers })).sessionId;
        // A replayed usage_update belongs to the earlier process, not to the first resumed turn.
        lastCost = undefined;
        let seen = 0;
        const session: AgentSession = {
          id: sessionId,
          prompt: async (text, promptSignal) => {
            turn = { reply: "" };
            // shortcut: an abort only stops waiting and the runner's close kills the agent, so an aborted turn's tokens are lost, until #35 sends session/cancel and handles late results.
            let stop = () => {};
            const aborted = new Promise<never>((_, reject) => {
              stop = () => reject(new Error(`prompt aborted: ${promptSignal.reason}`));
              if (promptSignal.aborted) stop();
              else promptSignal.addEventListener("abort", stop, { once: true });
            });
            const costBefore = lastCost;
            try {
              const res = await Promise.race([rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }), aborted]).catch((e) => {
                // A failed turn still reports the cost the agent told us about during it.
                const usage = lastCost !== costBefore ? usageOf(undefined, lastCost) : undefined;
                throw usage && e instanceof Error ? Object.assign(e, { usage }) : e;
              });
              const lines = readFileSync(results, "utf8").split("\n").filter(Boolean).map((l): Submitted => JSON.parse(l));
              const fresh = lines.slice(seen);
              seen = lines.length;
              for (const s of fresh) o.onUpdate({ kind: "submitted", ...s });
              // The last accepted result wins; with none accepted, the last rejected one lets the runner name the misfit.
              const pick = fresh.findLast((s) => !s.misfit) ?? fresh.at(-1);
              const usage = usageOf(res?.usage, lastCost);
              return { stopReason: String(res?.stopReason), reply: turn.reply, ...(pick ? { output: pick.output } : {}), ...(usage ? { usage } : {}) };
            } finally {
              promptSignal.removeEventListener("abort", stop);
              turn = undefined;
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
        throw signal.aborted ? new Error(`opening the session was aborted: ${signal.reason}`) : e;
      }
    },
  };
}
