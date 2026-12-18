// The Copilot app canvas extension (extensions/copilot), against a stand-in `agentflows serve`
// (test/fake-agentflows.ts): no Copilot app, no SDK, no runner and no agents, real or simulated.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after } from "node:test";
import { EventEmitter } from "node:events";
import { ActionError, canvasUrl, connectFrom, ensureServe, httpClient, makeActions, makeConnector, makeErrorPages, makeOpener, readConfig, type Config } from "../extensions/copilot/lib.mjs";

const repo = new URL("..", import.meta.url).pathname;
const extDir = join(repo, "extensions", "copilot");
const standIn = [process.execPath, join(repo, "test", "fake-agentflows.ts")];
const started: number[] = [];
after(() =>
  started.forEach((pid) => {
    try {
      process.kill(pid);
    } catch {}
  }),
);

/**
 * A port for a serve the extension starts itself, so it must be known before anything listens on it. One the system
 * hands out (listen on 0) comes from the ephemeral range, which the system keeps handing out, to other tests' servers
 * and to the local end of every outgoing connection, so it can be taken again before serve binds it (#533). This picks
 * outside that range, where only a fixed port could clash, and checks it is free.
 */
const [ephemeralLow, ephemeralHigh] = (() => {
  try {
    const [low, high] = readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim().split(/\s+/).map(Number);
    if (low > 0 && high >= low) return [low, high];
  } catch {}
  return [49152, 65535]; // macOS and the IANA range; Linux reads its own above.
})();
// The larger gap beside the range, up to 12000 ports: below it, or above it on a host whose range starts low.
const below = [Math.max(1024, ephemeralLow - 12000), ephemeralLow] as const;
const above = [ephemeralHigh + 1, Math.min(65536, ephemeralHigh + 12001)] as const;
const [pickFrom, pickTo] = below[1] - below[0] >= above[1] - above[0] ? below : above;
const freePort = async (): Promise<number> => {
  if (pickTo - pickFrom < 100) throw new Error(`no room outside the ephemeral port range ${ephemeralLow}-${ephemeralHigh} for a test serve`);
  for (let tries = 0; tries < 100; tries++) {
    const port = pickFrom + Math.floor(Math.random() * (pickTo - pickFrom));
    const free = await new Promise<boolean>((done) => {
      const s = createServer()
        .once("error", () => done(false))
        .listen(port, "127.0.0.1", () => s.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error(`no free port in ${pickFrom}-${pickTo - 1} after 100 tries`);
};
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A stand-in serve started through the extension, as the first action would, and its request log. */
async function startedServe() {
  const logFile = join(mkdtempSync(join(tmpdir(), "flows-copilot-")), "log.jsonl");
  process.env.FAKE_AGENTFLOWS_LOG = logFile;
  const root = mkdtempSync(join(tmpdir(), "flows-copilot-data-"));
  const config: Config = { port: await freePort(), cli: standIn, root, project: null };
  const connect = makeConnector(config);
  const session = realpathSync(mkdtempSync(join(tmpdir(), "flows-session-")));
  const first = await connect(session);
  if (first.pid) started.push(first.pid);
  return { config, connect, actions: makeActions(connect), log: () => lines(logFile), first, session };
}
const action = (actions: ReturnType<typeof makeActions>, name: string) => actions.find((a) => a.name === name)!;
/** get_run until the run reaches `status`: a cancel only asks, and the runner marks the run a moment later. */
async function statusBecomes(actions: ReturnType<typeof makeActions>, runId: string, status: string) {
  for (const until = Date.now() + 5000; Date.now() < until; await new Promise((r) => setTimeout(r, 100)))
    if ((await action(actions, "get_run").run({ runId })).status === status) return;
  assert.fail(`run ${runId} never became ${status}`);
}

test("the first action starts agentflows serve with the port, data folder and session folder; later ones reuse it", async () => {
  const { connect, log, first, config, session } = await startedServe();
  assert.equal(first.started, true);
  assert.equal(first.url, `http://127.0.0.1:${config.port}`);
  const again = await connect();
  assert.equal(again.started, false);
  const starts = log().filter((l) => l.started);
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0].started, ["serve", "--port", String(config.port), "--root", config.root]);
  assert.equal(starts[0].cwd, session);
});

test("a serve already running on the port is reused, not started again", async () => {
  const { config } = await startedServe();
  const spawn = (() => assert.fail("must not start a second serve")) as any;
  const out = await ensureServe(config, { spawn });
  assert.deepEqual(out, { url: `http://127.0.0.1:${config.port}`, started: false, token: readFileSync(join(config.root!, "server.token"), "utf8") });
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

test("launch_flow starts on serve's runner on real agents by default, and cancel_run cancels that run", async () => {
  const { actions, log, config } = await startedServe();
  const base = `http://127.0.0.1:${config.port}`;
  const launched = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "flaky test" } });
  assert.deepEqual(launched, { runId: "run-demo-1", mode: "runner", canvasUrl: `${base}/#/run/run-demo-1` });
  assert.deepEqual(log().find((l) => l.method === "POST" && l.path === "/api/flows/demo/runs")?.body, { mode: "runner", input: { topic: "flaky test" }, startedFrom: "copilot" });
  const run = await action(actions, "get_run").run({ runId: "run-demo-1" });
  assert.deepEqual([run.status, run.source, run.agents], ["waiting", "runner", ["claude"]]);

  // A named agent runs every step; a model is passed on as given.
  const named = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "x" }, agent: "copilot", model: "gpt-5" });
  assert.equal(named.runId, "run-demo-2");
  assert.deepEqual(log().filter((l) => l.path === "/api/flows/demo/runs")[1].body, { mode: "runner", input: { topic: "x" }, agent: "copilot", model: "gpt-5", startedFrom: "copilot" });
  assert.deepEqual((await action(actions, "get_run").run({ runId: named.runId })).agents, ["copilot"]);
  await assert.rejects(action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "x" }, agent: "nobody" }), (e: ActionError) => e.code === "rejected" && /--agent nobody is not in the agent config \(claude, copilot, codex\)/.test(e.message));

  assert.deepEqual(await action(actions, "cancel_run").run({ runId: "run-demo-1", reason: "Wrong ticket." }), { ok: true, runId: "run-demo-1" });
  assert.deepEqual(log().find((l) => l.path === "/api/runs/run-demo-1/cancel")?.body, { reason: "Wrong ticket." });
  // ok means the cancel was asked for: the stand-in, like serve's runner, marks the run cancelled a moment later.
  await statusBecomes(actions, "run-demo-1", "cancelled");
  await assert.rejects(action(actions, "cancel_run").run({ runId: "run-demo-1" }), (e: ActionError) => e.code === "rejected" && e.message === "The run has already ended.");
});

test("launch_flow refuses a mode, agent or model it cannot pass on, before calling serve", async () => {
  const { actions, log, first } = await startedServe();
  const launch = action(actions, "launch_flow");
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, mode: "t3" }), (e: ActionError) => e.code === "bad_input" && /mode is "runner" \(real agents\) or "sim"/.test(e.message));
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, agent: 3 }), (e: ActionError) => e.code === "bad_input" && /agent is a name/.test(e.message));
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, agent: "claude\u001b" }), (e: ActionError) => e.code === "bad_input" && /agent is a name/.test(e.message));
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, mode: "sim", model: "m" }), (e: ActionError) => e.code === "bad_input" && /^model is only for mode "runner"/.test(e.message));
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, mode: "sim", agent: "claude", model: "m" }), (e: ActionError) => e.code === "bad_input" && /^agent and model are only for mode "runner"/.test(e.message));
  await assert.rejects(launch.run({ flowId: "demo", input: { topic: "x" }, model: "gpt-5" }), (e: ActionError) => e.code === "bad_input" && /model needs agent too/.test(e.message));
  assert.equal(log().filter((l) => l.path === "/api/flows/demo/runs").length, 0);
  // The stand-in refuses it too, with serve's words, so the client's guard is not the only thing between it and a start.
  await assert.rejects(httpClient(first.url, fetch, first.token).startRun("demo", { topic: "x" }, { mode: "runner", model: "gpt-5" }), /--model needs --agent/);
});

test("launch_flow sends a brief with origin copilot-app, and its description carries the propose-then-wait rule (#395)", async () => {
  const { actions, log } = await startedServe();
  const launch = action(actions, "launch_flow");
  await launch.run({ flowId: "demo", input: { topic: "x" }, mode: "sim", brief: "## Goal\nShip it." });
  assert.deepEqual(log().find((l) => l.path === "/api/flows/demo/runs")?.body, {
    mode: "sim",
    input: { topic: "x" },
    brief: "## Goal\nShip it.",
    origin: { app: "copilot-app" },
    startedFrom: "copilot",
  });
  // An empty brief still goes to serve, whose refusal names the reason; a null one is no brief.
  await launch.run({ flowId: "demo", input: { topic: "x" }, mode: "sim", brief: "" });
  await launch.run({ flowId: "demo", input: { topic: "x" }, mode: "sim", brief: null });
  const bodies = log().filter((l) => l.path === "/api/flows/demo/runs").map((l) => l.body);
  assert.deepEqual([bodies[1].brief, bodies[1].origin], ["", { app: "copilot-app" }]);
  assert.ok(!("brief" in bodies[2]) && !("origin" in bodies[2]));

  for (const text of [launch.description, (launch.inputSchema as any).properties.brief.description])
    assert.match(text, /Goal, Done so far, Decisions made, Files and links, Open questions/);
  assert.match(launch.description, /propose the flow, its inputs and the brief in the chat, then wait for the person's yes/);
});

test("launch_flow, get_run and answer_human take a sim run through its Human step", async () => {
  const { actions, log, config } = await startedServe();
  const base = `http://127.0.0.1:${config.port}`;
  const launched = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "flaky test" }, mode: "sim" });
  assert.deepEqual(launched, { runId: "sim-demo-1", mode: "sim", canvasUrl: `${base}/#/run/sim-demo-1` });
  assert.deepEqual(log().find((l) => l.method === "POST" && l.path === "/api/flows/demo/runs")?.body, { mode: "sim", input: { topic: "flaky test" }, startedFrom: "copilot" });

  const run = await action(actions, "get_run").run({ runId: "sim-demo-1" });
  assert.deepEqual([run.status, run.source, run.agents], ["waiting", "sim", ["sim"]]);
  assert.deepEqual(run.questions, [{ step: "ask", title: "Ship?", message: null, choices: [{ value: "yes" }, { value: "no", requireReason: true }] }]);

  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "maybe" }), /"maybe" is not a choice of "Ship\?". Choices: yes, no\./);
  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "no" }), /"no" needs a reason\./);
  // The run waits on one question, so the step can be left out.
  assert.deepEqual(await action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "yes" }), { ok: true, runId: "sim-demo-1", step: "ask", choice: "yes" });
  assert.deepEqual(log().find((l) => l.path === "/api/runs/sim-demo-1/answer")?.body, { step: "ask", choice: "yes" });
  assert.equal((await action(actions, "get_run").run({ runId: "sim-demo-1" })).status, "completed");
  await assert.rejects(action(actions, "answer_human").run({ runId: "sim-demo-1", choice: "yes" }), /is not waiting on a question \(status completed\)/);
});

test("launch_flow passes serve's refusal on, and cancel_run cancels a sim run with a default reason", async () => {
  const { actions, log } = await startedServe();
  await assert.rejects(action(actions, "launch_flow").run({ flowId: "demo" }), (e: ActionError) => e.code === "rejected" && e.message === "Missing input: topic");
  await assert.rejects(action(actions, "launch_flow").run({ flowId: "nope", input: {} }), (e: ActionError) => e.code === "not_found");
  const { runId } = await action(actions, "launch_flow").run({ flowId: "demo", input: { topic: "x" }, mode: "sim" });
  assert.deepEqual(await action(actions, "cancel_run").run({ runId }), { ok: true, runId });
  assert.deepEqual(log().find((l) => l.path === `/api/runs/${runId}/cancel`)?.body, { reason: "Cancelled from the Copilot canvas." });
  await statusBecomes(actions, runId, "cancelled");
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
  assert.deepEqual(saved, { flowId: "demo", file: `${config.root}/flows/demo.flow.json`, source: "personal", issues: [], canvasUrl: `http://127.0.0.1:${config.port}/#/flow/demo` });
  const put = log().find((l) => l.method === "PUT");
  assert.equal(put.path, "/api/flows/demo?to=personal");
  assert.equal(put.body.name, "Demo 2");
  await assert.rejects(action(actions, "edit_flow").run({ flow, to: "elsewhere" }), /Say where to save it/);
  // serve only routes lowercase ids; anything else would come back as a bare "not found".
  await assert.rejects(action(actions, "edit_flow").run({ flow: { ...flow, id: "My-Flow" }, to: "personal" }), /flow ids use lowercase letters, digits and dashes/);
  await assert.rejects(action(actions, "validate_flow").run({ flow: { id: "My Flow", nodes: [] } }), /flow ids use lowercase letters, digits and dashes/);
  await assert.rejects(action(actions, "edit_flow").run({ flow: { id: "demo" }, to: "project" }), /The flow is malformed; not saved\. nodes is required$/);
});

test("overlapping first actions in one extension share one serve start", async () => {
  const logFile = join(mkdtempSync(join(tmpdir(), "flows-copilot-")), "log.jsonl");
  process.env.FAKE_AGENTFLOWS_LOG = logFile;
  const connect = makeConnector({ port: await freePort(), cli: standIn, root: null, project: null });
  const both = await Promise.all([connect(), connect()]);
  both.forEach((s) => s.pid && started.push(s.pid));
  assert.equal(both[0].url, both[1].url);
  assert.equal(lines(logFile).filter((l) => l.started).length, 1);
});

test("two extension processes starting serve at once both end up on the one that got the port", async () => {
  const config: Config = { port: await freePort(), cli: standIn, root: null, project: null };
  const both = await Promise.all([makeConnector(config)(), makeConnector(config)()]);
  both.forEach((s) => s.pid && started.push(s.pid));
  assert.deepEqual(both.map((s) => s.url), [`http://127.0.0.1:${config.port}`, `http://127.0.0.1:${config.port}`]);
  assert.ok(both.some((s) => s.started));
});

test("a port that accepts connections but never answers is reported as busy, not started over", async () => {
  const hung: Server = createServer(() => {});
  await new Promise<void>((r) => hung.listen(0, "127.0.0.1", r));
  const port = (hung.address() as AddressInfo).port;
  const spawn = (() => assert.fail("must not start serve on a busy port")) as any;
  try {
    await assert.rejects(ensureServe({ port, cli: standIn, root: null, project: null }, { spawn }), (e: ActionError) => e.code === "port_busy" && /did not answer within 2s/.test(e.message));
  } finally {
    hung.closeAllConnections();
    hung.close();
  }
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
  assert.throws(() => readConfig(dir, { AGENTFLOWS_CLI: "[]" }), /must list the command/);
  for (const [bad, message] of [
    ["null", /must hold one JSON object/],
    ["[1]", /must hold one JSON object/],
    ['{"cli": []}', /"cli" must list the command/],
    ['{"cli": ["node", 3]}', /"cli" must list the command/],
    ['{"root": 5}', /"root" must be a folder path/],
  ] as const) {
    writeFileSync(join(dir, "config.json"), bad);
    assert.throws(() => readConfig(dir, {}), (e: ActionError) => e.code === "bad_config" && message.test(e.message), bad);
  }
  writeFileSync(join(dir, "config.json"), JSON.stringify({ root: "data", project: "/abs" }));
  assert.deepEqual(readConfig(dir, {}), { port: 4747, cli: ["agentflows"], root: join(dir, "data"), project: "/abs" });
  writeFileSync(join(dir, "config.json"), "{ nope");
  assert.throws(() => readConfig(dir, {}), /config\.json is not valid JSON/);
});

test("the canvas opens the run canvas, the editor or the home list", () => {
  assert.equal(canvasUrl("http://127.0.0.1:4747", { runId: "sim-a b" }), "http://127.0.0.1:4747/#/run/sim-a%20b");
  assert.equal(canvasUrl("http://127.0.0.1:4747", { flowId: "demo" }), "http://127.0.0.1:4747/#/flow/demo");
  assert.equal(canvasUrl("http://127.0.0.1:4747"), "http://127.0.0.1:4747/");
  // The canvas panel's URL carries the token for the page to take (#130).
  assert.equal(canvasUrl("http://127.0.0.1:4747", { runId: "r" }, "T"), "http://127.0.0.1:4747/#/run/r?token=T");
  assert.equal(canvasUrl("http://127.0.0.1:4747", {}, "T"), "http://127.0.0.1:4747/#token=T");
});

test("every call carries the token serve wrote; a serve on another data folder is refused with which folder to set", async () => {
  const { actions, log, config, first } = await startedServe();
  // While serve starts, the extension reads the token file and then asks whether serve is up: serve can write its token
  // between the two, so a start-up probe may go without it and be refused before a retry carries it (#532). Every call
  // from the first one serve accepted on must carry it.
  const accepted = log().findIndex((l) => l.method && !l.refused);
  assert.ok(accepted >= 0, "serve accepted the extension's start-up probe");
  assert.ok(log().slice(0, accepted).every((l) => l.started || (l.refused && l.method === "GET" && l.path === "/api/settings")), "only start-up probes went without the token");
  await action(actions, "list_flows").run({});
  assert.equal(first.token, readFileSync(join(config.root!, "server.token"), "utf8"));
  assert.ok(log().some((l) => l.path === "/api/flows"), "list_flows reached serve");
  assert.deepEqual(log().slice(accepted).filter((l) => l.refused), []);
  // A token-less client is refused by the stand-in, as by serve.
  await assert.rejects(httpClient(first.url).listFlows(), (e: ActionError) => e.code === "rejected" && /API token/.test(e.message));
  const other: Config = { ...config, root: mkdtempSync(join(tmpdir(), "flows-copilot-other-")) };
  const spawn = (() => assert.fail("must not start a second serve")) as any;
  await assert.rejects(ensureServe(other, { spawn }), (e: ActionError) => e.code === "token_refused" && e.message.includes(join(other.root!, "server.token")));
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

/** A spawn that fails as Node's does when the command is not on PATH, so no real `agentflows` is ever started. */
const notOnPath = (() => {
  const child = Object.assign(new EventEmitter(), { pid: undefined, unref() {}, kill() {} });
  setImmediate(() => child.emit("error", Object.assign(new Error("spawn agentflows ENOENT"), { code: "ENOENT" })));
  return child;
}) as any;

test("with no config.json the canvas opens an error page that says what to fix, and opens serve once config.json is fixed (#78)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-copilot-noconfig-"));
  const configFile = join(dir, "config.json");
  // Env picks a free port only, so a serve on 4747 on this machine is never reused.
  const env = { AGENTFLOWS_PORT: String(await freePort()) };
  let spawn = notOnPath;
  const connect = connectFrom(dir, { env, spawn: (...a: unknown[]) => spawn(...a) });
  const errorPages = makeErrorPages();
  after(() => errorPages.close());
  // Keeps the pid of the serve the second open starts, so after() stops it.
  const tracked = async (cwd?: string) => {
    const s = await connect(cwd);
    if (s.pid) started.push(s.pid);
    return s;
  };
  const open = makeOpener(tracked, { configFile, errorPages });

  const failed = await open({});
  assert.equal(failed.title, "Agentflows: not started");
  assert.match(failed.status!, /^Agentflows couldn't start: Could not start agentflows serve with `agentflows serve --port \d+`: spawn agentflows ENOENT\. `agentflows` was not found/);
  assert.match(failed.url, /^http:\/\/127\.0\.0\.1:\d+\/\d+$/);
  const res = await fetch(failed.url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /^text\/html/);
  const page = await res.text();
  assert.match(page, /<h1>Agentflows couldn't start<\/h1>/);
  assert.ok(page.includes("spawn agentflows ENOENT"), "the page shows the error");
  assert.ok(page.includes(`<code>${configFile}</code>`), "the page names the config.json to write");
  assert.match(page, /AGENTFLOWS_CLI/);
  assert.match(page, /Error code: <code>serve_failed<\/code>/);

  // The config is read again after the failed start: fixing config.json is enough, no extension reload.
  const root = mkdtempSync(join(tmpdir(), "flows-copilot-data-"));
  writeFileSync(configFile, JSON.stringify({ cli: standIn, root }));
  process.env.FAKE_AGENTFLOWS_LOG = join(root, "log.jsonl");
  spawn = (await import("node:child_process")).spawn;
  const opened = await open({ runId: "run-demo-1" });
  const token = readFileSync(join(root, "server.token"), "utf8");
  assert.equal(opened.url, `http://127.0.0.1:${env.AGENTFLOWS_PORT}/#/run/run-demo-1?token=${token}`);
  assert.equal(opened.status, "Started agentflows serve");
  assert.equal(lines(join(root, "log.jsonl")).filter((l) => l.started).length, 1);
});

test("the error page escapes the message, and a bad config.json is named on it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-copilot-badconfig-"));
  writeFileSync(join(dir, "config.json"), "{ nope");
  const errorPages = makeErrorPages();
  after(() => errorPages.close());
  const open = makeOpener(connectFrom(dir, { env: {} }), { configFile: join(dir, "config.json"), errorPages });
  const failed = await open(undefined);
  assert.match(failed.status!, /config\.json is not valid JSON/);
  const page = await (await fetch(failed.url)).text();
  assert.match(page, /Error code: <code>bad_config<\/code>/);
  assert.match(page, /Fix <code>[^<]*config\.json<\/code>/);

  const shown = await errorPages.show({ code: "failed", message: '<script>alert("x")</script>' });
  const escaped = await (await fetch(shown)).text();
  assert.ok(!escaped.includes("<script>"));
  assert.ok(escaped.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.equal((await fetch(shown.replace(/\/\d+$/, "/999"))).status, 404);

  // The config path is escaped too.
  const odd = await errorPages.show({ code: "bad_config", message: "x", configFile: "/a&b/<i>/config.json" });
  const oddPage = await (await fetch(odd)).text();
  assert.ok(oddPage.includes("<code>/a&amp;b/&lt;i&gt;/config.json</code>"));
  assert.ok(!oddPage.includes("<i>"));

  // The cap drops the page viewed longest ago: one a panel keeps open outlives 20 newer failures.
  for (let i = 0; i < 20; i++) {
    const viewed = await fetch(shown);
    assert.equal(viewed.status, 200);
    await viewed.text();
    await errorPages.show({ code: "failed", message: `newer ${i}` });
  }
  assert.equal((await fetch(shown)).status, 200);
  assert.equal((await fetch(odd)).status, 404);
});

/** A spawn that keeps what it was given, then fails as notOnPath does, so nothing is started. */
function recordingSpawn() {
  const calls: { bin: string; args: string[]; opts: any }[] = [];
  const spawn = ((bin: string, args: string[], opts: any) => {
    calls.push({ bin, args, opts });
    return notOnPath();
  }) as any;
  return { calls, spawn };
}

test("serve starts with the directory of an absolute `node` cli[0] first on its PATH, so the adapters' `node` is the same one (#270)", async () => {
  const { calls, spawn } = recordingSpawn();
  const before = process.env.PATH;
  const node26 = join(tmpdir(), "node26", "bin", "node");
  process.env.PATH = ["/old/node22/bin", "/usr/bin"].join(delimiter);
  try {
    await assert.rejects(ensureServe({ port: await freePort(), cli: [node26, "/repo/src/cli.ts"], root: null, project: null }, { spawn, waitMs: 0 }));
  } finally {
    process.env.PATH = before;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, node26);
  assert.equal(calls[0].opts.env.PATH, [join(tmpdir(), "node26", "bin"), "/old/node22/bin", "/usr/bin"].join(delimiter));
});

test("a cli[0] that is not an absolute node, such as a bare, relative or wrapper command, leaves the child's PATH as it is (#270)", async () => {
  for (const bin of ["agentflows", "bin/node", "node", join(tmpdir(), "wrapper", "bin", "agentflows")]) {
    const { calls, spawn } = recordingSpawn();
    await assert.rejects(ensureServe({ port: await freePort(), cli: [bin], root: null, project: null }, { spawn, waitMs: 0 }));
    assert.equal(calls[0].opts.env.PATH, process.env.PATH, bin);
  }
});
