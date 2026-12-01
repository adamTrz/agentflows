// Spike: drive any ACP agent over stdio. Usage: node acp-run.mjs <cwd> <model-substring|-> <cancel|nocancel> -- <agent cmd...>
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
const [cwd, modelWant, mode, , cmd, ...args] = process.argv.slice(2);
const outFile = join(import.meta.dirname, `out-${process.pid}.json`);
const agent = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "inherit"] });
let nextId = 1;
const pending = new Map();
const updates = {};
let lastUsageUpdate = null;
const send = (m) => agent.stdin.write(JSON.stringify(m) + "\n");
const request = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ jsonrpc: "2.0", id, method, params }); });
createInterface({ input: agent.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && pending.has(m.id) && !m.method) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
  if (m.method === "session/update") { const t = m.params.update.sessionUpdate; updates[t] = (updates[t] ?? 0) + 1; if (t === "usage_update") lastUsageUpdate = m.params.update; return; }
  if (m.method === "session/request_permission") {
    const opt = m.params.options.find((o) => o.kind === "allow_once") ?? m.params.options[0];
    updates.permission_requests = (updates.permission_requests ?? 0) + 1;
    send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: opt.optionId } } }); return;
  }
  if (m.id !== undefined && m.method) { updates[`unhandled:${m.method}`] = 1; send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not supported" } }); }
});
const t0 = Date.now();
const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { "github.com/copilot": { interactive: false } } }, clientInfo: { name: "flows-spike", version: "0" } });
console.log("agent:", init.agentInfo?.name, init.agentInfo?.version, "caps:", JSON.stringify({ load: init.agentCapabilities?.loadSession, session: init.agentCapabilities?.sessionCapabilities, mcp: init.agentCapabilities?.mcpCapabilities }));
const mcp = { name: "flows", command: process.execPath, args: [join(import.meta.dirname, "submit-mcp.mjs"), outFile, "fixed,blocked"], env: [] };
const ses = await request("session/new", { cwd, mcpServers: [mcp] });
const models = ses.models?.availableModels?.map((x) => x.modelId) ?? [];
const cfgModel = ses.configOptions?.find((o) => o.category === "model" || o.id === "model");
console.log("session:", ses.sessionId, "models:", models.slice(0, 12).join(","), "| config model options:", cfgModel?.options?.map((o) => o.value).slice(0, 12).join(","));
if (modelWant !== "-") {
  const pick = models.find((x) => x.includes(modelWant)) ?? cfgModel?.options?.find((o) => String(o.value).includes(modelWant))?.value;
  if (ses.models && pick) await request("session/set_model", { sessionId: ses.sessionId, modelId: pick }).then(() => console.log("set_model", pick), (e) => console.log("set_model failed", e.message));
  else if (cfgModel && pick) await request("session/set_config_option", { sessionId: ses.sessionId, configId: cfgModel.id, value: pick }).then(() => console.log("set_config_option", pick), (e) => console.log("set_config_option failed", e.message));
}
const prompt = (text) => request("session/prompt", { sessionId: ses.sessionId, prompt: [{ type: "text", text }] });
const brief = "math.js has a bug in add. Fix it. When done, call the submit_output tool of the flows MCP server with {exit, message}; exits: fixed, blocked. Do not just write the JSON in your reply.";
let r = await prompt(brief);
console.log("turn 1:", "stopReason", r.stopReason, "usage", JSON.stringify(r.usage), "ms", Date.now() - t0);
for (let c = 0; c < 2 && !existsSync(outFile); c++) {
  r = await prompt("Your turn ended without an accepted result. Do not redo the work: call submit_output now.");
  console.log(`correction ${c + 1}:`, r.stopReason);
}
console.log("submitted:", existsSync(outFile) ? readFileSync(outFile, "utf8") : "NONE");
console.log("updates:", JSON.stringify(updates), "last usage_update:", JSON.stringify(lastUsageUpdate));
if (mode === "cancel") {
  const p = prompt("Run the shell command `sleep 60 && echo done` and report its output.");
  setTimeout(() => send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: ses.sessionId } }), Number(process.env.CANCEL_MS ?? 2000));
  const c0 = Date.now();
  const rc = await p.catch((e) => ({ stopReason: "error " + e.message }));
  console.log("cancel: stopReason", rc.stopReason, "after ms", Date.now() - c0);
}
rmSync(outFile, { force: true });
agent.kill();
process.exit(0);
