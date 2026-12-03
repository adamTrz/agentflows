// The ACP backend: one agent process per step session, driven over stdio JSON-RPC (Agent Client Protocol, version 1).
// The step's result comes back through its own submit_output MCP server (submit-mcp.ts), which the agent starts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBackend, AgentSession, Usage } from "./agent.ts";
import { peer } from "./jsonrpc.ts";

const SUBMIT_MCP = new URL("./submit-mcp.ts", import.meta.url).pathname;
const PROTOCOL_VERSION = 1;
const KILL_GRACE_MS = 2000;
const STDERR_KEEP = 4000;

export type AcpAgent = { id: string; command: string[]; env?: Record<string, string> };

type Submitted = { output: unknown; misfit?: string };

/** ACP reports token counts on the prompt response; anything else in it is ignored. */
const usageOf = (u: any, cost: Usage["cost"] | undefined): Usage | undefined => {
  if (!u || typeof u.totalTokens !== "number") return undefined;
  const out: Usage = { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, totalTokens: u.totalTokens };
  if (typeof u.cachedReadTokens === "number") out.cachedReadTokens = u.cachedReadTokens;
  if (typeof u.cachedWriteTokens === "number") out.cachedWriteTokens = u.cachedWriteTokens;
  if (cost) out.cost = cost;
  return out;
};

export function acpBackend(agent: AcpAgent): AgentBackend {
  return {
    id: agent.id,
    open: async (o, signal) => {
      if (o.continueThread) throw new Error(`continuing another step's session is not built for ACP agents yet (#26)`);
      // shortcut: the model, workspace and runtime mode options are not applied; the model mapping is #38, workspaces #26, permissions #35.
      const cwd = typeof o.options.project === "string" ? o.options.project : process.cwd();
      const dir = mkdtempSync(join(tmpdir(), "agentflows-acp-"));
      const results = join(dir, "results.jsonl");
      writeFileSync(results, "");
      const [command, ...args] = agent.command;
      // Its own process group, so closing the session also ends the MCP server and any tool the agent started.
      const child = spawn(command, args, { cwd, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...agent.env } });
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
        // shortcut: every agent request is refused, including permission requests; the permission policy is #35.
        request: (method) => {
          o.onUpdate({ kind: "agent_request_refused", method });
          throw new Error(`agentflows does not support ${method} yet`);
        },
      });
      child.on("error", (e) => rpc.fail(e));
      child.on("exit", (code, sig) => rpc.fail(new Error(`the agent exited (${sig ?? `code ${code}`})${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : ""}`)));
      child.stdin.on("error", () => {});
      const close = async () => {
        child.stdin.end();
        killGroup("SIGTERM");
        const timer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
        await exited;
        clearTimeout(timer);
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
        const { sessionId } = await rpc.request("session/new", { cwd, mcpServers });
        let seen = 0;
        const session: AgentSession = {
          id: sessionId,
          prompt: async (text, promptSignal) => {
            turn = { reply: "" };
            // shortcut: an abort only stops waiting; the runner then closes the session, which kills the agent. session/cancel and late results are #35.
            let stop = () => {};
            const aborted = new Promise<never>((_, reject) => {
              stop = () => reject(new Error(`prompt aborted: ${promptSignal.reason}`));
              if (promptSignal.aborted) stop();
              else promptSignal.addEventListener("abort", stop, { once: true });
            });
            try {
              const res = await Promise.race([rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }), aborted]);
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
