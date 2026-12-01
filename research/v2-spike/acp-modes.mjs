// Spike: list the modes and config options an ACP agent offers on session/new. No prompt is sent.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const [cwd, , cmd, ...args] = process.argv.slice(2);
const agent = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "ignore"] });
let nextId = 1; const pending = new Map();
const send = (m) => agent.stdin.write(JSON.stringify(m) + "\n");
const request = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ jsonrpc: "2.0", id, method, params }); });
createInterface({ input: agent.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && pending.has(m.id) && !m.method) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
});
await request("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { "github.com/copilot": { interactive: false } } }, clientInfo: { name: "flows-spike", version: "0" } });
const s = await request("session/new", { cwd, mcpServers: [] });
console.log("modes:", JSON.stringify(s.modes?.availableModes?.map((m) => m.id)), "current:", s.modes?.currentModeId);
console.log("config:", JSON.stringify(s.configOptions?.map((o) => ({ id: o.id, values: o.options?.map((x) => x.value).slice(0, 8) }))));
agent.kill(); process.exit(0);
