import "./git-isolation.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RunSummary, RunView } from "../src/model/run.ts";
import type { RunAdapter } from "../src/runs/run-source.ts";
import { openHome } from "../src/home.ts";
import { startServer } from "../src/server/server.ts";
import type { FlowLibrary, Usage } from "../web/src/api.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";
import { sqliteModule } from "../src/runs/t3-db.ts";

const { DatabaseSync } = sqliteModule();

// Some tests aim at ~/.t3 to see it refused: a shell that allows writing there must not let them.
delete process.env.AGENTFLOWS_ALLOW_LIVE_T3;

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
// The T3 adapter reads T3's database for run inputs; this keeps it off the real one.
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;

/** Starts the server on the given adapters and returns a JSON client for it. */
async function serve(t: test.TestContext, runAdapters: RunAdapter[] | undefined, { workflowsDir = null, t3Cli = null, flowFiles = {}, projectFlag }: { workflowsDir?: string | null; t3Cli?: string[] | null; flowFiles?: Record<string, string>; projectFlag?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "flows-root-"));
  cpSync(join(repo, "flows"), join(root, "flows"), { recursive: true });
  for (const [name, text] of Object.entries(flowFiles)) writeFileSync(join(root, "flows", name), text);
  const notes: { title: string; text: string; runId: string }[] = [];
  const notify = (title: string, text: string, runId: string) => void notes.push({ title, text, runId });
  const server = startServer({ home: openHome(root), token: "test-token", port: 0, workflowsDir, t3Cli, runAdapters, notify, projectFlag });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  };
  return { call, root, notes };
}

/** Resolves once `check` passes, polling every 20ms; fails after `ms`. */
async function until(check: () => boolean, ms = 2000) {
  for (const end = Date.now() + ms; !check(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const asking = memoryRun({ runId: "ask-1", status: "waiting", detail: "question answer", input: { project: "/repo", ticket: "Fix the login button" } }, [
  { name: "investigate", kind: "agent" },
  {
    name: "answer",
    kind: "ask",
    status: "running",
    request: { title: "Worth fixing?", choices: ["yes", { value: "no", requireReason: true }] },
  },
]);
const ended = memoryRun({ runId: "done-1", status: "completed", result: { ending: "planned" }, startedAt: "2026-12-01T09:00:00.000Z", endedAt: "2026-12-01T09:30:00.000Z" });
const child = memoryRun({ runId: "ask-1.child", parentRunId: "ask-1", parentStep: "implement" });

test("the run list shows every adapter's top-level runs, newest first, summarized", async (t) => {
  const { call } = await serve(t, [memoryRuns("sim", [asking, child]).adapter, memoryRuns("t3", [ended]).adapter]);
  const { status, data } = await call<RunSummary[]>("GET", "/api/runs");
  assert.equal(status, 200);
  assert.deepEqual(
    data.map((r) => [r.runId, r.source, r.subject, r.outcome, r.needsYou, r.produced]),
    [
      ["ask-1", "sim", "Fix the login button", "Needs you: Your answer", true, null],
      ["done-1", "t3", "Investigate and decide", "Planned", false, 0],
    ],
  );
});

test("a run's detail comes from the adapter that has it, with where it came from and what it led to", async (t) => {
  const { call } = await serve(t, [memoryRuns("sim", [asking, child]).adapter, memoryRuns("t3", [ended]).adapter]);
  const { data } = await call<RunView>("GET", "/api/runs/ask-1");
  assert.deepEqual([data.source, data.flowId, data.run.input?.ticket, data.steps.map((s) => s.name)], ["sim", "investigate-and-decide", "Fix the login button", ["investigate", "answer"]]);
  assert.deepEqual([data.produced, data.retry, data.retryOf, data.retries], [[], null, null, []]);
  assert.equal((await call<RunView>("GET", "/api/runs/done-1")).data.source, "t3");
  assert.deepEqual(await call("GET", "/api/runs/nobody"), { status: 404, data: { error: 'No run "nobody".' } });
});

test("an answer must pick a choice of the open question, with a reason where the choice needs one", async (t) => {
  const runs = memoryRuns("t3", [asking]);
  const { call } = await serve(t, [runs.adapter]);
  const answer = (body: object) => call<{ error?: string }>("POST", "/api/runs/ask-1/answer", body);
  assert.deepEqual(await answer({ step: "investigate", choice: "yes" }), { status: 409, data: { error: 'No open question "investigate".' } });
  assert.deepEqual(await answer({ step: "answer", choice: "maybe" }), { status: 400, data: { error: '"maybe" is not a choice.' } });
  assert.deepEqual(await answer({ step: "answer", choice: "no", reason: "  " }), { status: 400, data: { error: "This choice needs a reason." } });
  assert.deepEqual(runs.answers, []);
  assert.deepEqual(await answer({ step: "answer", choice: "no", reason: "Not ours." }), { status: 200, data: { ok: true } });
  assert.deepEqual(await answer({ step: "answer", choice: "yes" }), { status: 200, data: { ok: true } });
  assert.deepEqual(runs.answers, [
    { runId: "ask-1", step: "answer", choice: "no", reason: "Not ours." },
    { runId: "ask-1", step: "answer", choice: "yes" },
  ]);
});

test("cancelling a run hands its reason, or a default one, to the run's adapter", async (t) => {
  const sim = memoryRuns("sim", [asking]);
  const t3 = memoryRuns("t3", [ended]);
  const { call } = await serve(t, [sim.adapter, t3.adapter]);
  assert.equal((await call("POST", "/api/runs/ask-1/cancel", { reason: " Wrong ticket. " })).status, 200);
  assert.equal((await call("POST", "/api/runs/done-1/cancel", {})).status, 200);
  assert.deepEqual(sim.cancels, [{ runId: "ask-1", reason: "Wrong ticket." }]);
  assert.deepEqual(t3.cancels, [{ runId: "done-1", reason: "Cancelled from Flows." }]);
});

test("a T3 run is stuck when its adapter says the child it waits on has ended", async (t) => {
  const waiting = memoryRun({ runId: "parent-1", status: "waiting", detail: "implement/start" });
  const { call } = await serve(t, [memoryRuns("t3", [waiting], ["parent-1/implement/start"]).adapter]);
  const { data } = await call<RunSummary[]>("GET", "/api/runs");
  assert.deepEqual(data.map((r) => [r.runId, r.stuck, r.outcome]), [["parent-1", true, "At: Implement chain"]]);
});

test("a run still open when the server starts is watched again: it notifies when it needs you and when it ends", async (t) => {
  const open = structuredClone(asking);
  const { notes } = await serve(t, [memoryRuns("t3", [open]).adapter]);
  await until(() => notes.length === 1);
  assert.deepEqual(notes[0], { title: "Investigate and decide needs you", text: "Worth fixing?", runId: "ask-1" });
  Object.assign(open.run, { status: "completed", detail: "Answered", endedAt: "2026-12-01T11:00:00.000Z" });
  await until(() => notes.length === 2);
  assert.deepEqual(notes[1], { title: "Investigate and decide completed", text: "Answered", runId: "ask-1" });
});

test("a T3 run still open when the server starts is watched again once the T3 CLI answers, however late", async (t) => {
  const { notes } = await serve(t, undefined, { t3Cli: [process.execPath, join(repo, "test", "fake-t3.ts")] });
  await until(() => notes.length === 1, 8000);
  assert.deepEqual(notes[0], { title: "Investigate and decide needs you", text: "Worth fixing?", runId: "t3-ask-1" });
});

/** Changes what the investigate-and-decide flow does, so installing it again would replace the installed file. */
function editFlow(root: string) {
  const file = join(root, "flows", "investigate-and-decide.flow.json");
  const flow = JSON.parse(readFileSync(file, "utf8"));
  flow.description = `${flow.description ?? ""} Edited.`;
  writeFileSync(file, JSON.stringify(flow, null, 2));
}

test("with a T3 CLI, settings say so once it answers, and a T3 run's detail has no runner models or agent", async (t) => {
  const { call, notes } = await serve(t, undefined, { t3Cli: [process.execPath, join(repo, "test", "fake-t3.ts")] });
  // The server watches the open T3 run once the CLI answers; closing it before then leaves that watcher behind.
  await until(() => notes.length === 1, 8000);
  let settings: { t3: boolean; t3Cli: boolean } = { t3: false, t3Cli: false };
  for (const end = Date.now() + 8000; !settings.t3 && Date.now() < end; await new Promise((r) => setTimeout(r, 100))) settings = (await call<typeof settings>("GET", "/api/settings")).data;
  assert.deepEqual([settings.t3Cli, settings.t3], [true, true]);
  const { data } = await call<RunView>("GET", "/api/runs/t3-ask-1");
  assert.deepEqual([data.source, data.engine, data.agents, "models" in data, "agent" in data], ["t3", "t3", [], false, false]);
});

/** A T3 home whose database holds one finished Flows run, today, with one Claude thread that reported tokens. */
function t3HomeWithRun() {
  const home = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  mkdirSync(join(home, "userdata"));
  const db = new DatabaseSync(join(home, "userdata", "statev2.sqlite"));
  db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, status TEXT, started_at TEXT, ended_at TEXT, input_json TEXT, parent_run_id TEXT);
    CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, started_at TEXT, ended_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, payload_json TEXT);`);
  const start = new Date(Date.now() - 60_000).toISOString();
  const end = new Date().toISOString();
  db.prepare("INSERT INTO workflow_runs VALUES (?, ?, ?, ?, ?, ?, ?)").run("t3-run", "flow-one", "completed", start, end, JSON.stringify({ project: "/repo" }), null);
  db.prepare("INSERT INTO workflow_steps VALUES (?, ?, ?, ?, ?, ?)").run("t3-run", "plan", "agent", "th-1", start, end);
  db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?)").run("th-1", JSON.stringify({ modelSelection: { instanceId: "claudeAgent", model: "opus" } }));
  db.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?)").run("th-1", JSON.stringify({ turnTokenUsage: { inputTokens: 5, outputTokens: 2, usageStatus: "complete" } }));
  db.close();
  return home;
}

test("the Usage API says whether T3's runs are counted and whether T3 is on this machine, and filters by project (#430)", async (t) => {
  const before = process.env.T3CODE_HOME;
  t.after(() => void (process.env.T3CODE_HOME = before));
  const none = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  const found = t3HomeWithRun();
  // No T3 CLI answers here ("false"), so no T3 run is watched; the database is read all the same while one is set.
  const cases: [string[] | null, string, boolean, boolean, number][] = [
    [null, none, false, false, 0],
    [null, found, false, true, 0],
    [["false"], none, false, false, 0],
    [["false"], found, true, true, 1],
  ];
  for (const [t3Cli, home, t3, t3Found, runs] of cases) {
    process.env.T3CODE_HOME = home;
    const { call } = await serve(t, [memoryRuns("runner", []).adapter], { t3Cli });
    const { data } = await call<Usage>("GET", "/api/usage");
    assert.deepEqual([data.t3, data.t3Found, data.history.runs], [t3, t3Found, runs], `T3 CLI ${t3Cli ? "set" : "unset"}, ${home === found ? "with" : "without"} T3's database`);
    if (!runs) continue;
    assert.deepEqual(data.runs.map((r) => [r.runId, r.engine, r.agents.map((a) => [a.agent, a.model, a.inputTokens])]), [["t3-run", "t3", [["claude", "opus", 5]]]]);
    // A project filter keeps the run of its own project, in the history and in the tables' runs, and no other's.
    const mine = (await call<Usage>("GET", "/api/usage?project=%2Frepo")).data;
    assert.deepEqual([mine.history.runs, mine.runs.map((r) => r.runId)], [1, ["t3-run"]]);
    const other = (await call<Usage>("GET", "/api/usage?project=%2Felsewhere")).data;
    assert.deepEqual([other.history.runs, other.runs], [0, []]);
  }
});

test("installing into the live ~/.t3 is refused with 403 before anything is written", async (t) => {
  const { call } = await serve(t, undefined, { workflowsDir: join(homedir(), ".t3", "workflows") });
  assert.deepEqual(await call("POST", "/api/flows/investigate-and-decide/install"), {
    status: 403,
    data: { error: "Refusing to write into ~/.t3. Set AGENTFLOWS_ALLOW_LIVE_T3=1 to install into the live T3 home." },
  });
});

test("starting a T3 run installs the flow first, so it fails the same way while a changed flow has open runs", async (t) => {
  const workflowsDir = mkdtempSync(join(tmpdir(), "flows-wf-"));
  const { call, root } = await serve(t, [memoryRuns("t3", [asking]).adapter], { workflowsDir });
  assert.equal((await call("POST", "/api/flows/investigate-and-decide/install")).status, 200);
  editFlow(root);
  const start = await call<{ error: string }>("POST", "/api/flows/investigate-and-decide/runs", { mode: "t3", input: { ticket: "Fix it", project: "/repo" } });
  assert.equal(start.status, 409);
  assert.match(start.data.error, /^Investigate and decide has an open run on T3 \("Fix the login button"\)/);
});

test("starting a run that lacks a required input is refused, naming it, before any run starts (#192)", async (t) => {
  const { call } = await serve(t, [memoryRuns("sim", []).adapter]);
  const start = await call<{ error: string }>("POST", "/api/flows/investigate-and-decide/runs", { mode: "sim", input: { ticket: "Fix it" } });
  assert.deepEqual(start, { status: 400, data: { error: 'Investigate and decide needs the input "project".' } });
});

test("starting a flow that doesn't pass a subflow's required input is refused as not ready, naming both (#283)", async (t) => {
  const end = { id: "e", kind: "end", name: "E" };
  const child = { format: "agentflows/v1", id: "child", name: "Child", version: 1, inputs: [{ id: "need", required: true }], start: ["e"], nodes: [end], edges: [] };
  const parent = { ...child, id: "parent", name: "Parent", inputs: [], start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "S", flow: "child" }, end], edges: [{ from: "s", exit: "e", to: "e" }] };
  const { call } = await serve(t, [memoryRuns("sim", []).adapter], { flowFiles: { "child.flow.json": JSON.stringify(child), "parent.flow.json": JSON.stringify(parent) } });
  const start = await call<{ error: string; issues: { code: string; message: string }[] }>("POST", "/api/flows/parent/runs", { mode: "sim", input: {} });
  assert.equal(start.status, 409);
  assert.deepEqual(start.data.issues.map((i) => [i.code, i.message]), [["subflow_input_missing", '"S" calls "child", which needs the input "need"; add an input "need" to this flow, or map "need" in the node\'s inputs, to pass it on.']]);
});

// A flow whose one required input has a default, for the #282 route tests.
const defaulted = { format: "agentflows/v1", id: "defaulted", name: "Defaulted", version: 1, inputs: [{ id: "verify", required: true, default: "hello" }], start: ["c"], nodes: [{ id: "c", kind: "command", name: "C", command: "echo {{input.verify|sh}}" }, { id: "e", kind: "end", name: "E" }], edges: [{ from: "c", exit: "pass", to: "e" }] };

test("starting a run without a required input that has a default runs on the default, and a given value wins (#282)", async (t) => {
  const { call } = await serve(t, undefined, { flowFiles: { "defaulted.flow.json": JSON.stringify(defaulted) } });
  const inputOf = async (input: Record<string, string>) => {
    const start = await call<{ runId: string }>("POST", "/api/flows/defaulted/runs", { mode: "sim", input });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    let run: { status: string; input?: Record<string, string> } | undefined;
    for (const end = Date.now() + 5000; Date.now() < end && run?.status !== "completed"; await new Promise((r) => setTimeout(r, 50)))
      run = (await call<{ run: typeof run }>("GET", `/api/runs/${start.data.runId}`)).data.run;
    assert.equal(run?.status, "completed", JSON.stringify(run));
    return run?.input;
  };
  assert.deepEqual(await inputOf({}), { verify: "hello" });
  assert.deepEqual(await inputOf({ verify: "" }), { verify: "hello" });
  assert.deepEqual(await inputOf({ verify: "bye" }), { verify: "bye" });
});

test("a flow's own default for a required out or project wins over the route's stand-in, which fills in only without one (#282)", async (t) => {
  const active = mkdtempSync(join(tmpdir(), "flows-active-"));
  const own = mkdtempSync(join(tmpdir(), "flows-own-"));
  // One flow per input id and default; `default: ""` counts as none, as investigate-and-decide's `out` relies on.
  const cases = { out: { own: "docs/plans", none: undefined, empty: "" }, project: { own, none: undefined, empty: "" } };
  const flowFiles: Record<string, string> = {};
  for (const [input, defaults] of Object.entries(cases))
    for (const [kind, value] of Object.entries(defaults)) {
      const id = `${input}-${kind}`;
      const declared = { id: input, required: true, ...(value === undefined ? {} : { default: value }) };
      flowFiles[`${id}.flow.json`] = JSON.stringify({ ...defaulted, id, name: id, inputs: [declared], nodes: [{ id: "c", kind: "command", name: "C", command: `echo {{input.${input}|sh}}` }, defaulted.nodes[1]] });
    }
  const { call } = await serve(t, undefined, { flowFiles, projectFlag: active });
  const valueOf = async (input: string, kind: string) => {
    const start = await call<{ runId: string }>("POST", `/api/flows/${input}-${kind}/runs`, { mode: "sim", input: {} });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    let run: { status: string; input?: Record<string, string> } | undefined;
    for (const end = Date.now() + 5000; Date.now() < end && run?.status !== "completed"; await new Promise((r) => setTimeout(r, 50)))
      run = (await call<{ run: typeof run }>("GET", `/api/runs/${start.data.runId}`)).data.run;
    assert.equal(run?.status, "completed", JSON.stringify(run));
    return run?.input?.[input];
  };
  assert.equal(await valueOf("out", "own"), "docs/plans");
  assert.match((await valueOf("out", "none")) ?? "", /\/plans$/);
  assert.match((await valueOf("out", "empty")) ?? "", /\/plans$/);
  assert.equal(await valueOf("project", "own"), own);
  assert.equal(await valueOf("project", "none"), active);
  assert.equal(await valueOf("project", "empty"), active);
});

test("starting a run with an input that isn't text is refused, naming it, instead of taking the default (#282)", async (t) => {
  const { call } = await serve(t, undefined, { flowFiles: { "defaulted.flow.json": JSON.stringify(defaulted) } });
  const start = (input: unknown) => call<{ error?: string; runId?: string }>("POST", "/api/flows/defaulted/runs", { mode: "sim", input });
  assert.deepEqual(await start({ verify: false }), { status: 400, data: { error: 'The input "verify" must be text, not a boolean.' } });
  assert.deepEqual(await start({ verify: 3 }), { status: 400, data: { error: 'The input "verify" must be text, not a number.' } });
  assert.deepEqual(await start({ verify: { a: 1 } }), { status: 400, data: { error: 'The input "verify" must be text, not an object.' } });
  assert.deepEqual(await start(["x"]), { status: 400, data: { error: "The run's input must be an object of input ids to text values." } });
  const ok = await start({ verify: "bye" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.data.runId);
});

test("installing a changed flow while the T3 CLI does not answer fails, since its open runs cannot be checked", async (t) => {
  const workflowsDir = mkdtempSync(join(tmpdir(), "flows-wf-"));
  const { call, root } = await serve(t, [memoryRuns("t3", []).adapter], { workflowsDir, t3Cli: ["false"] });
  const install = (body?: object) => call<{ error?: string }>("POST", "/api/flows/investigate-and-decide/install", body);
  assert.equal((await install()).status, 200);
  editFlow(root);
  const refused = await install();
  assert.equal(refused.status, 409);
  assert.match(refused.data.error!, /^T3 is not answering, so Flows cannot check Investigate and decide for open runs/);
  assert.equal((await install({ force: true })).status, 200);
});

test("installing a changed flow fails once the T3 CLI stops answering, even when it answered at start", async (t) => {
  const workflowsDir = mkdtempSync(join(tmpdir(), "flows-wf-"));
  const down = join(mkdtempSync(join(tmpdir(), "flows-t3down-")), "down");
  const { call, root } = await serve(t, undefined, { workflowsDir, t3Cli: [process.execPath, join(repo, "test", "fake-t3.ts"), "--down-if", down] });
  const install = () => call<{ error?: string }>("POST", "/api/flows/investigate-and-decide/install");
  assert.equal((await install()).status, 200);
  editFlow(root);
  assert.match((await install()).data.error!, /^Investigate and decide has an open run on T3/);
  writeFileSync(down, "");
  const refused = await install();
  assert.equal(refused.status, 409);
  assert.match(refused.data.error!, /^T3 is not answering, so Flows cannot check Investigate and decide for open runs/);
});

test("a server closed before its first look at the open runs ends watches none of them, so its process exits (#562)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-close-"));
  const calls = join(dir, "calls");
  const child = spawn(process.execPath, [join(repo, "test", "fixtures", "serve-and-close.ts"), join(dir, "root"), calls], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => (err += d));
  try {
    // Without the fix the process never exits; the deadline only catches that.
    let deadline: NodeJS.Timeout | undefined;
    const exited = await Promise.race([once(child, "exit"), new Promise((r) => (deadline = setTimeout(r, 20_000, null)))]);
    clearTimeout(deadline);
    assert.ok(exited, "the process was still running 20 s after the server closed");
    assert.equal((exited as [number | null])[0], 0, err);
    // The check, then the look at the open runs, both answered after the close: the run was listed, and not watched.
    assert.equal(readFileSync(calls, "utf8"), "list\nlist\n");
  } finally {
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a flow file that does not parse is listed with its path and hides nothing else: the server stays up and watches runs", async (t) => {
  const { call, notes, root } = await serve(t, [memoryRuns("t3", [structuredClone(asking)]).adapter], { flowFiles: { "half-edited.flow.json": "{ half-edited" } });
  await until(() => notes.length === 1);
  assert.equal((await call("GET", "/api/settings")).status, 200);
  const { data } = await call<FlowLibrary>("GET", "/api/flows");
  assert.deepEqual(data.invalid.map((f) => [f.id, f.file, f.source, f.issues[0].code]), [["half-edited", join(root, "flows", "half-edited.flow.json"), "personal", "unreadable"]]);
  assert.ok(data.flows.some((f) => f.id === "investigate-and-decide"));
});
