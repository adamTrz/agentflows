// A stand-in for `agentflows serve`, for the Copilot extension's tests: the HTTP routes the extension uses, over
// one in-memory flow whose runs wait on a Human step. A start with mode "runner" stands for serve's runner on real
// agents and one without stands for a sim run; neither runs anything. Every start and request is appended as a JSON
// line to FAKE_AGENTFLOWS_LOG. With --root, it writes an API token to <root>/server.token once listening and refuses
// /api/* without it, as serve does (#130).
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { port: { type: "string" }, root: { type: "string" }, project: { type: "string" } } });
if (positionals[0] !== "serve") process.exit(2);
const log = (entry: unknown) => process.env.FAKE_AGENTFLOWS_LOG && appendFileSync(process.env.FAKE_AGENTFLOWS_LOG, JSON.stringify(entry) + "\n");
log({ started: process.argv.slice(2), cwd: process.cwd() });

const flow = {
  format: "agentflows/v1",
  id: "demo",
  name: "Demo",
  version: 1,
  inputs: [{ id: "topic", required: true, description: "What to look at" }],
  start: ["ask"],
  nodes: [
    { id: "ask", kind: "human", name: "Ship?", title: "Ship?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No", requireReason: true }] },
    { id: "end", kind: "end", name: "Done" },
  ],
  edges: [{ from: "ask", exit: "yes", to: "end" }],
};
// The agent config serve's runner checks a named agent against.
const agentConfig = ["claude", "copilot", "codex"];
const runs = new Map<string, { status: string; input: unknown; answered: unknown; source: "sim" | "runner"; agents: string[]; cancelling?: boolean }>();
let next = 1;

const detail = (runId: string) => {
  const r = runs.get(runId)!;
  const waiting = r.status === "waiting";
  return {
    run: { runId, workflow: "flow-demo", version: 1, title: "Demo", status: r.status, detail: null, result: null, parentRunId: null, parentStep: null, input: r.input, startedAt: "", updatedAt: "", endedAt: null },
    steps: [
      { name: "ask", kind: "ask", status: waiting ? "running" : "completed", attempts: 1, detail: null, threadId: null, result: r.answered, startedAt: "", endedAt: null, request: { title: "Ship?", choices: [{ value: "yes" }, { value: "no", requireReason: true }] } },
    ],
    source: r.source,
    engine: "runner",
    agents: r.agents,
    flowId: "demo",
    children: [],
  };
};

const token = randomBytes(16).toString("hex");
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (values.root && req.headers.authorization !== `Bearer ${token}`) {
    log({ method: req.method, path: url.pathname, refused: "token" });
    return res.writeHead(401, { "content-type": "application/json" }), res.end(JSON.stringify({ error: "Flows needs its API token", auth: "token" }));
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  log({ method: req.method, path: url.pathname + url.search, body });
  const send = (status: number, data: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(data)));
  const p = url.pathname;
  let m: RegExpExecArray | null;
  if (req.method === "GET" && p === "/api/settings") return send(200, { workflowsDir: null, t3: false, projects: [], project: values.project ?? null });
  if (req.method === "GET" && p === "/api/flows") return send(200, { flows: [flow], sources: { demo: "built-in" }, invalid: [], overridesBuiltIn: [] });
  if (req.method === "POST" && (m = /^\/api\/flows\/([^/]+)\/runs$/.exec(p))) {
    if (m[1] !== "demo") return send(404, { error: "No such flow." });
    if (!body.input?.topic) return send(400, { error: "Missing input: topic" });
    if (body.mode === "t3") return send(400, { error: "The stand-in serve does not start T3 runs." });
    if (body.mode === "runner") {
      // serve's checkPick (src/runner/agents.ts), word for word.
      if (body.agent && !agentConfig.includes(body.agent)) return send(400, { error: `--agent ${body.agent} is not in the agent config (${agentConfig.join(", ")})` });
      if (body.model && !body.agent) return send(400, { error: "--model needs --agent: it sets the model of every step on that agent" });
      const runId = `run-demo-${next++}`;
      runs.set(runId, { status: "waiting", input: body.input, answered: null, source: "runner", agents: [body.agent ?? "claude"] });
      return send(200, { runId });
    }
    const runId = `sim-demo-${next++}`;
    runs.set(runId, { status: "waiting", input: body.input, answered: null, source: "sim", agents: ["sim"] });
    return send(200, { runId });
  }
  if (req.method === "GET" && (m = /^\/api\/runs\/([^/]+)$/.exec(p))) return runs.has(m[1]) ? send(200, detail(m[1])) : send(404, { error: `No run "${m[1]}".` });
  if (req.method === "POST" && (m = /^\/api\/runs\/([^/]+)\/answer$/.exec(p))) {
    const r = runs.get(m[1])!;
    r.answered = body;
    r.status = "completed";
    return send(200, { ok: true });
  }
  if (req.method === "POST" && (m = /^\/api\/runs\/([^/]+)\/cancel$/.exec(p))) {
    const r = runs.get(m[1]);
    if (!r) return send(404, { error: `No run "${m[1]}".` });
    if (r.status !== "waiting") return send(409, { error: "The run has already ended." });
    // As on serve, cancel only asks: the runner marks the run cancelled a moment later, once its agents are stopped.
    if (!r.cancelling) setTimeout(() => (r.status = "cancelled"), 300);
    r.cancelling = true;
    return send(200, { ok: true });
  }
  if (req.method === "POST" && /^\/api\/flows\/[^/]+\/readiness$/.test(p)) return send(200, { issues: body.nodes?.length ? [] : [{ code: "no_nodes", path: "nodes", message: "The flow has no steps." }] });
  if (req.method === "PUT" && (m = /^\/api\/flows\/([^/]+)$/.exec(p))) {
    if (!Array.isArray(body.nodes)) return send(400, { error: "The flow is malformed; not saved.", issues: [{ code: "missing", path: "nodes", message: "nodes is required" }] });
    return send(200, { flow: body, source: url.searchParams.get("to"), file: `${values.root ?? "/data"}/flows/${m[1]}.flow.json`, issues: [] });
  }
  send(404, { error: "not found" });
});
server.once("listening", () => {
  if (!values.root) return;
  mkdirSync(values.root, { recursive: true });
  writeFileSync(join(values.root, "server.token"), token, { mode: 0o600 });
});
server.listen(Number(values.port ?? 4747), "127.0.0.1");
