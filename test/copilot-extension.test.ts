// The Copilot app canvas extension (.github/extensions/agentflows), against a stand-in `agentflows serve`
// (test/fake-agentflows.ts): no Copilot app, no SDK, no runner and no agents.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { ActionError, canvasUrl, ensureServe, makeActions, makeConnector, readConfig, type Config } from "../.github/extensions/agentflows/lib.mjs";

const repo = new URL("..", import.meta.url).pathname;
const extDir = join(repo, ".github", "extensions", "agentflows");
const standIn = [process.execPath, join(repo, "test", "fake-agentflows.ts")];
const started: number[] = [];
after(() => started.forEach((pid) => process.kill(pid)));

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A stand-in serve started through the extension, as the first action would, and its request log. */
async function startedServe() {
  const logFile = join(mkdtempSync(join(tmpdir(), "flows-copilot-")), "log.jsonl");
  process.env.FAKE_AGENTFLOWS_LOG = logFile;
  const config: Config = { port: await freePort(), cli: standIn, root: "/data", project: null };
  const connect = makeConnector(config);
  const session = realpathSync(mkdtempSync(join(tmpdir(), "flows-session-")));
  const first = await connect(session);
  if (first.pid) started.push(first.pid);
  return { config, connect, actions: makeActions(connect), log: () => lines(logFile), first, session };
}
const action = (actions: ReturnType<typeof makeActions>, name: string) => actions.find((a) => a.name === name)!;

test("the first action starts agentflows serve with the port, data folder and session folder; later ones reuse it", async () => {
  const { connect, log, first, config, session } = await startedServe();
  assert.equal(first.started, true);
  assert.equal(first.url, `http://127.0.0.1:${config.port}`);
  const again = await connect();
  assert.equal(again.started, false);
  const starts = log().filter((l) => l.started);
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0].started, ["serve", "--port", String(config.port), "--root", "/data"]);
  assert.equal(starts[0].cwd, session);
});

test("a serve already running on the port is reused, not started again", async () => {
  const { config } = await startedServe();
  const spawn = (() => assert.fail("must not start a second serve")) as any;
  const out = await ensureServe(config, { spawn });
  assert.deepEqual(out, { url: `http://127.0.0.1:${config.port}`, started: false });
});

test("a port held by something that is not agentflows serve is refused with a way out", async () => {
  const other: Server = createServer((_req, res) => res.end("<html>hello</html>"));
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const port = (other.address() as AddressInfo).port;
  try {
    await assert.rejects(ensureServe({ port, cli: standIn, root: null, project: null }), (e: ActionError) => e.code === "port_taken" && /not agentflows serve/.test(e.message));
  } finally {
    other.close();
  }
});

test("a serve command that does not start says which command failed and where its log is", async () => {
  const config: Config = { port: await freePort(), cli: [process.execPath, "-e", "process.exit(3)"], root: null, project: null };
  await assert.rejects(ensureServe(config, { waitMs: 5000 }), (e: ActionError) => e.code === "serve_failed" && /exited with code 3/.test(e.message) && /agentflows-serve-\d+\.log/.test(e.message));
});

test("launch_flow, get_run and answer_human take a sim run through its Human step", async () => {
  const { actions, log, config } = await startedServe();
  const base = `http://127.0.0.1:${config.port}`;
  const launched = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "flaky test" } });
  assert.deepEqual(launched, { runId: "sim-demo-1", canvasUrl: `${base}/#/run/sim-demo-1` });
  assert.deepEqual(log().find((l) => l.method === "POST" && l.path === "/api/flows/demo/runs")?.body, { input: { topic: "flaky test" } });

  const run = await action(actions, "get_run").run({ runId: "sim-demo-1" });
  assert.equal(run.status, "waiting");
  assert.deepEqual(run.questions, [{ step: "ask", title: "Ship?", message: null, choices: [{ value: "yes" }, { value: "no", requireReason: true }] }]);

  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "maybe" }), /"maybe" is not a choice of "Ship\?". Choices: yes, no\./);
  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "no" }), /"no" needs a reason\./);
  // The run waits on one question, so the step can be left out.
  assert.deepEqual(await action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "yes" }), { ok: true, runId: "sim-demo-1", step: "ask", choice: "yes" });
  assert.deepEqual(log().find((l) => l.path === "/api/runs/sim-demo-1/answer")?.body, { step: "ask", choice: "yes" });
  assert.equal((await action(actions, "get_run").run({ runId: "sim-demo-1" })).status, "completed");
  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "yes" }), /is not waiting on a question \(status completed\)/);
});

test("launch_flow passes serve's refusal on, and cancel_run cancels with a default reason", async () => {
  const { actions, log } = await startedServe();
  await assert.rejects(action(actions, "launch_flow").run({ flowId: "demo" }), (e: ActionError) => e.code === "rejected" && e.message === "Missing input: topic");
  await assert.rejects(action(actions, "launch_flow").run({ flowId: "nope", input: {} }), (e: ActionError) => e.code === "not_found");
  const { runId } = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "x" } });
  assert.deepEqual(await action(actions, "cancel_run").run({ runId }), { ok: true, runId });
  assert.deepEqual(log().find((l) => l.path === `/api/runs/${runId}/cancel`)?.body, { reason: "Cancelled from the Copilot canvas." });
  assert.equal((await action(actions, "get_run").run({ runId })).status, "cancelled");
});

test("list_flows lists flows with their inputs, and gives one whole flow by id", async () => {
  const { actions } = await startedServe();
  const listed = await action(actions, "list_flows").run({});
  assert.deepEqual(listed.flows, [{ id: "demo", name: "Demo", version: 1, source: "built-in", description: null, inputs: [{ id: "topic", required: true, default: null, description: "What to look at" }] }]);
  const one = await action(actions, "list_flows").run({ flowId: "demo" });
  assert.equal(one.flow.nodes.length, 2);
  await assert.rejects(action(actions, "list_flows").run({ flowId: "nope" }), /No flow "nope". Flows: demo\./);
});

test("validate_flow checks a saved flow by id or a draft, and edit_flow saves where it is told", async () => {
  const { actions, log, config } = await startedServe();
  assert.deepEqual(await action(actions, "validate_flow").run({ flowId: "demo" }), { flowId: "demo", ready: true, issues: [] });
  const draft = { id: "draft", nodes: [] };
  assert.deepEqual(await action(actions, "validate_flow").run({ flow: draft }), { flowId: "draft", ready: false, issues: [{ code: "no_nodes", path: "nodes", message: "The flow has no steps." }] });

  const { flow } = await action(actions, "list_flows").run({ flowId: "demo" });
  const saved = await action(actions, "edit_flow").run({ flow: { ...flow, name: "Demo 2" }, to: "personal" });
  assert.deepEqual(saved, { flowId: "demo", file: "/data/flows/demo.flow.json", source: "personal", issues: [], canvasUrl: `http://127.0.0.1:${config.port}/#/flow/demo` });
  const put = log().find((l) => l.method === "PUT");
  assert.equal(put.path, "/api/flows/demo?to=personal");
  assert.equal(put.body.name, "Demo 2");
  await assert.rejects(action(actions, "edit_flow").run({ flow, to: "elsewhere" }), /Say where to save it/);
  await assert.rejects(action(actions, "edit_flow").run({ flow: { id: "demo" }, to: "project" }), /The flow is malformed; not saved\. missing at nodes: nodes is required/);
});

test("config: env wins over config.json, which wins over the defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-copilot-config-"));
  assert.deepEqual(readConfig(dir, {}), { port: 4747, cli: ["agentflows"], root: null, project: null });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 4800, cli: ["/n/node", "/r/src/cli.ts"], root: "/d", project: "/p" }));
  assert.deepEqual(readConfig(dir, {}), { port: 4800, cli: ["/n/node", "/r/src/cli.ts"], root: "/d", project: "/p" });
  assert.deepEqual(readConfig(dir, { AGENTFLOWS_PORT: "4900", AGENTFLOWS_CLI: "node /x/cli.js", AGENTFLOWS_HOME: "/h" }), { port: 4900, cli: ["node", "/x/cli.js"], root: "/h", project: "/p" });
  assert.deepEqual(readConfig(dir, { AGENTFLOWS_CLI: '["/a b/node", "cli.ts"]' }).cli, ["/a b/node", "cli.ts"]);
  assert.throws(() => readConfig(dir, { AGENTFLOWS_PORT: "abc" }), /port must be a number/);
  assert.throws(() => readConfig(dir, { AGENTFLOWS_CLI: "[nope" }), (e: ActionError) => e.code === "bad_config" && /not a JSON array/.test(e.message));
  writeFileSync(join(dir, "config.json"), "{ nope");
  assert.throws(() => readConfig(dir, {}), /config\.json is not valid JSON/);
});

test("the canvas opens the run canvas, the editor or the home list", () => {
  assert.equal(canvasUrl("http://127.0.0.1:4747", { runId: "sim-a b" }), "http://127.0.0.1:4747/#/run/sim-a%20b");
  assert.equal(canvasUrl("http://127.0.0.1:4747", { flowId: "demo" }), "http://127.0.0.1:4747/#/flow/demo");
  assert.equal(canvasUrl("http://127.0.0.1:4747"), "http://127.0.0.1:4747/");
});

test("the extension declares every ticket action, imports only the SDK the app resolves, and pins the version it was tested on", () => {
  const actions = makeActions(async () => assert.fail("not called"));
  assert.deepEqual(actions.map((a) => a.name), ["list_flows", "launch_flow", "get_run", "answer_human", "cancel_run", "validate_flow", "edit_flow"]);
  for (const a of actions) assert.equal((a.inputSchema as { type: string }).type, "object", a.name);
  const source = readFileSync(join(extDir, "extension.mjs"), "utf8");
  assert.deepEqual([...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort(), ["./lib.mjs", "@microsoft/copilot-sdk/extension", "node:path", "node:url"]);
  assert.match(readFileSync(join(extDir, "package.json"), "utf8"), /"@microsoft\/copilot-sdk": "\d+\.\d+\.\d+(-[\w.]+)?"/);
  // The agentflows package itself gains no dependency.
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies), ["effect"]);
  assert.ok(!JSON.stringify(pkg).includes("copilot-sdk"));
});
