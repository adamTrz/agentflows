// Spike: does a session survive the agent process? Usage: node acp-reload.mjs <cwd> <remember|recall> <sessionId|-> -- <agent cmd...>
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const [cwd, mode, sid, , cmd, ...args] = process.argv.slice(2);
const agent = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "ignore"] });
let nextId = 1; const pending = new Map(); let text = "";
const send = (m) => agent.stdin.write(JSON.stringify(m) + "\n");
const request = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ jsonrpc: "2.0", id, method, params }); });
createInterface({ input: agent.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && pending.has(m.id) && !m.method) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
  else if (m.method === "session/update" && m.params.update.sessionUpdate === "agent_message_chunk" && m.params.update.content?.type === "text") text += m.params.update.content.text;
  else if (m.id !== undefined && m.method) send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } });
});
const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { "github.com/copilot": { interactive: false } } }, clientInfo: { name: "flows-spike", version: "0" } });
let sessionId = sid;
if (mode === "remember") sessionId = (await request("session/new", { cwd, mcpServers: [] })).sessionId;
else if (init.agentCapabilities?.sessionCapabilities?.resume) { await request("session/resume", { sessionId, cwd, mcpServers: [] }); console.log("used session/resume"); }
else { await request("session/load", { sessionId, cwd, mcpServers: [] }); console.log("used session/load"); text = ""; }
const r = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: mode === "remember" ? "Remember the word pelican. Reply only: ok" : "Which word did I ask you to remember? Reply with the word only." }] });
console.log(mode, sessionId, r.stopReason, JSON.stringify(text.trim().slice(-80)));
agent.kill(); process.exit(0);
