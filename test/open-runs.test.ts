// One run source for the CLI and serve (#365): `agentflows answer` checks an answer as serve does, and the CLI's handoff
// and report see the run view serve shows, through src/runs/open-runs.ts.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome, type Home } from "../src/home.ts";
import { buildReport } from "../src/report.ts";
import { openRuns } from "../src/runs/open-runs.ts";
import type { RunAdapter } from "../src/runs/run-source.ts";
import { startServer } from "../src/server/server.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));
const fakeT3 = `${process.execPath} ${join(repo, "test", "fake-t3.ts")}`;
const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Runs `agentflows <args>` on a data folder, with no terminal and the fake T3 CLI. */
const cli = (home: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((done) => {
    const child = execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], { env: { ...process.env, CI: "", AGENTFLOWS_HOME: home, AGENTFLOWS_T3_CLI: fakeT3, ...env } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
    );
    child.stdin?.end();
  });

async function serve(t: test.TestContext, home: Home, runAdapters?: RunAdapter[]) {
  const server = startServer({ home, workflowsDir: null, t3Cli: null, notify: () => {}, port: 0, token: "test-token", runAdapters });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  };
}

/** A data folder holding one waiting runner run: an open Human step whose "rework" choice needs a reason, and a finished step. */
function waitingRun() {
  const dir = temp("home");
  const home = openHome(join(dir, "data"));
  const runId = "run-ask-1";
  mkdirSync(join(home.runsDir, runId), { recursive: true });
  const at = "2026-12-11T10:00:00.000Z";
  const steps = [
    { name: "plan", kind: "agent", status: "completed", attempts: 1, detail: null, threadId: null, result: { exit: "done", message: "Planned." }, startedAt: at, endedAt: at },
    { name: "review", kind: "ask", status: "running", attempts: 1, detail: null, threadId: null, result: null, startedAt: at, endedAt: null, request: { title: "Ship it?", choices: [{ value: "ship" }, { value: "rework", requireReason: true }] } },
  ];
  const run = { runId, workflow: "flow-investigate-and-decide", version: 1, title: "Investigate and decide", status: "waiting", detail: null, result: null, parentRunId: null, parentStep: null, input: {}, startedAt: at, updatedAt: at, endedAt: null };
  writeFileSync(join(home.runsDir, runId, "run.json"), JSON.stringify({ run, steps }));
  return { home, runId, answers: join(home.runsDir, runId, "answers") };
}

test("agentflows answer refuses a step with no open question, a choice it doesn't offer and a missing reason, with serve's messages", async (t) => {
  const { home, runId, answers } = waitingRun();
  const call = await serve(t, home);
  const cases = [
    { step: "plan", choice: "ship", message: 'No open question "plan".' },
    { step: "review", choice: "maybe", message: '"maybe" is not a choice.' },
    { step: "review", choice: "rework", message: "This choice needs a reason." },
    { step: "review", choice: "rework", reason: "  ", message: "This choice needs a reason." },
  ];
  for (const c of cases) {
    const served = await call<{ error: string }>("POST", `/api/runs/${runId}/answer`, { step: c.step, choice: c.choice, reason: c.reason });
    assert.equal(served.data.error, c.message, `serve: ${c.step} ${c.choice}`);
    const r = await cli(home.dir, ["answer", runId, c.step, c.choice, ...(c.reason ? [c.reason] : [])]);
    assert.equal(r.code, 1, `cli: ${c.step} ${c.choice}`);
    assert.match(r.out, new RegExp(`^${literally(c.message)}$`, "m"));
    assert.ok(!existsSync(answers), `nothing is written for ${c.step} ${c.choice}`);
  }
  const ok = await cli(home.dir, ["answer", runId, "review", "rework", "The plan skips the migration."]);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(JSON.parse(readFileSync(join(answers, "review.json"), "utf8")), { choice: "rework", reason: "The plan skips the migration." });
});

test("agentflows answer delivers a T3 run's answer through the T3 CLI, as serve does, and refuses a choice T3 doesn't offer", async () => {
  const home = openHome(join(temp("home"), "data"));
  const signals = join(temp("signals"), "signals.jsonl");
  const refused = await cli(home.dir, ["answer", "t3-ask-1", "answer", "maybe"], { FAKE_T3_SIGNALS: signals });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^"maybe" is not a choice\.$/m);
  assert.ok(!existsSync(signals));
  const r = await cli(home.dir, ["answer", "t3-ask-1", "answer", "yes"], { FAKE_T3_SIGNALS: signals });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readFileSync(signals, "utf8").trim().split("\n").map((l) => JSON.parse(l)), [["--run", "t3-ask-1", "--wait", "answer", "--", JSON.stringify({ choice: "yes" })]]);
});

test("serve and the run source the CLI opens give the same run view, hand-off brief and report for the same run", async (t) => {
  const home = openHome(join(temp("home"), "data"));
  const project = temp("project");
  const done = memoryRun({ runId: "run-done-1", status: "completed", result: { ending: "planned" }, input: { project } }, [{ name: "write-up", kind: "agent", result: { exit: "written", message: "Decision log written." } }]);
  const adapter = { ...memoryRuns("runner", [done]).adapter, detail: async () => ({ ...structuredClone(done), agents: ["claude"] }) };
  mkdirSync(join(home.runsDir, "run-done-1"), { recursive: true });
  const call = await serve(t, home, [adapter]);
  const runs = openRuns({ runsDir: home.runsDir }, { cli: null }, { library: (folder) => loadLibrary(flowLayers(home, folder)), adapters: [adapter] });

  const view = await runs.view("run-done-1");
  assert.deepEqual([view.engine, view.runFolder, view.agents], ["runner", join(home.runsDir, "run-done-1"), ["claude"]]);
  assert.deepEqual((await call("GET", "/api/runs/run-done-1")).data, JSON.parse(JSON.stringify(view)));

  const handoff = await runs.handoff("run-done-1");
  const preview = (await call<{ brief: string; warnings: string[]; project: string }>("GET", "/api/runs/run-done-1/handoff")).data;
  assert.deepEqual([preview.brief, preview.warnings, preview.project], [handoff.brief, handoff.warnings, handoff.folder]);
  assert.match(handoff.brief, new RegExp(`^${literally(`Run: run-done-1 (its record: ${join(home.runsDir, "run-done-1")})`)}$`, "m"));

  const { facts, ctx } = await runs.reportInputs("run-done-1", "test-token");
  assert.deepEqual(facts.run?.agents.map((a) => a.id), ["claude"]);
  const served = (await call("GET", "/api/runs/run-done-1/report?what=it+stopped")).data;
  assert.deepEqual(served, JSON.parse(JSON.stringify(buildReport(facts, ctx, { what: "it stopped", include: { logs: false }, logsCopied: false }))));
});

test("an id that can't name a run folder is no run: every run-source call refuses it before an adapter sees it", async () => {
  const data = temp("data");
  const runsDir = join(data, "runs");
  mkdirSync(runsDir);
  // "../x" from the runs folder is a folder that exists, so only the id check keeps it out.
  mkdirSync(join(data, "x"));
  const asked: string[] = [];
  const { adapter } = memoryRuns("runner", [memoryRun({ runId: "../x", status: "completed" })]);
  const spy: RunAdapter = { ...adapter, has: (id) => (asked.push(id), adapter.has(id)) };
  const runs = openRuns({ runsDir }, { cli: null }, { library: () => loadLibrary([]), adapters: [spy] });
  const refused = (call: Promise<unknown>) => call.then(() => assert.fail("../x was served"), (e) => [e.status, e.message]);
  const noRun = [404, 'No run "../x".'];
  assert.deepEqual(await refused(runs.view("../x")), noRun);
  assert.deepEqual(await refused(runs.detail("../x")), noRun);
  assert.deepEqual(await refused(runs.answer("../x", { step: "review", choice: "ship" })), noRun);
  assert.deepEqual(await refused(runs.handoff("../x")), noRun);
  assert.deepEqual(await refused(runs.handoffTarget("../x")), noRun);
  assert.deepEqual(await refused(runs.reportInputs("../x", null)), noRun);
  assert.deepEqual(await refused(runs.cancel("../x", "stop")), noRun);
  assert.deepEqual(await refused(runs.transcript("../x", "plan")), noRun);
  assert.deepEqual(await refused(Promise.resolve().then(() => runs.sourceOf("../x"))), noRun);
  assert.deepEqual(await refused(Promise.resolve().then(() => runs.noteRetry("../x", "run-1"))), noRun);
  assert.deepEqual(asked, []);
  assert.equal(existsSync(join(runsDir, "retries.json")), false);
  // A retry's `of` is only a value in retries.json, so an odd one is kept as serve kept it, after the run it names started.
  runs.noteRetry("run-2", "../x");
  assert.deepEqual(JSON.parse(readFileSync(join(runsDir, "retries.json"), "utf8")), { "run-2": "../x" });
});

test("the run view gives a run folder for a simulated run, as for any Flows runner run, and none for a T3 run", async () => {
  const runsDir = temp("runs");
  const project = temp("project");
  const sim = memoryRun({ runId: "sim-done-1", status: "completed", result: { ending: "planned" }, input: { project } });
  const t3 = memoryRun({ runId: "t3-run-1", status: "completed" });
  mkdirSync(join(runsDir, "sim-done-1"));
  mkdirSync(join(runsDir, "t3-run-1"));
  const runs = openRuns({ runsDir }, { cli: null }, { library: () => loadLibrary([]), adapters: [memoryRuns("sim", [sim]).adapter, memoryRuns("t3", [t3]).adapter] });
  const view = await runs.view("sim-done-1");
  assert.deepEqual([view.source, view.engine, view.runFolder], ["sim", "runner", join(runsDir, "sim-done-1")]);
  // So the hand-off brief names the simulated run's record, as it does a real one's.
  const { brief } = await runs.handoff("sim-done-1");
  assert.match(brief, new RegExp(literally(`Run: sim-done-1 (its record: ${join(runsDir, "sim-done-1")})`)));
  assert.equal((await runs.view("t3-run-1")).runFolder, null);
});

test("a hand-off takes only a finished top-level run whose project is an absolute folder that still exists, for serve and the CLI alike", async () => {
  const runsDir = temp("runs");
  const project = temp("project");
  const ended = { status: "completed" as const, result: { ending: "planned" } };
  const all = [
    memoryRun({ runId: "run-open-1", status: "running", input: { project } }),
    memoryRun({ runId: "run-done-1.child", parentRunId: "run-done-1", parentStep: "implement", ...ended, input: { project } }),
    memoryRun({ runId: "run-dash-1", ...ended, input: { project: "--help" } }),
    memoryRun({ runId: "run-rel-1", ...ended, input: { project: "some/folder" } }),
    memoryRun({ runId: "run-none-1", ...ended, input: {} }),
    memoryRun({ runId: "run-moved-1", ...ended, input: { project: join(project, "moved-away") } }),
  ];
  const runs = openRuns({ runsDir }, { cli: null }, { library: () => loadLibrary([]), adapters: [memoryRuns("runner", all).adapter] });
  const refusal = (runId: string) => runs.handoff(runId).then(() => assert.fail(`${runId} was handed off`), (e) => [e.status, e.message]);
  assert.deepEqual(await refusal("run-open-1"), [409, "Run run-open-1 has not ended yet (running); hand it off once it reaches an ending."]);
  assert.deepEqual(await refusal("run-done-1.child"), [409, "Run run-done-1.child is part of run run-done-1; hand off that run instead."]);
  assert.deepEqual(await refusal("run-dash-1"), [409, 'Run run-dash-1\'s project "--help" starts with "-" and would read as an option, so there is no project to open the app on.']);
  assert.deepEqual(await refusal("run-rel-1"), [409, 'Run run-rel-1\'s project "some/folder" is a relative path, not an absolute folder, so there is no project to open the app on.']);
  assert.deepEqual(await refusal("run-none-1"), [409, "Run run-none-1 names no project folder, so there is no project to open the app on."]);
  assert.deepEqual(await refusal("run-moved-1"), [409, `The run's project folder ${join(project, "moved-away")} no longer exists, so there is no project to open the app on.`]);
});

test("agentflows report on a run with real agents carries them, as serve's report does", async () => {
  const { home, runId } = waitingRun();
  writeFileSync(join(home.runsDir, runId, "start.json"), JSON.stringify({ workflow: "flow-investigate-and-decide", hash: "h", payload: null, agents: {}, models: { default: { agent: "claude" } } }));
  const r = await cli(home.dir, ["report", runId, "--what", "It asked twice"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Agents: claude/m);
});

test("openT3Runs asks T3 the way the front end says, and lists only the T3 adapter's runs (#366)", async () => {
  const runsDir = temp("runs");
  const t3 = memoryRun({ runId: "t3-open", status: "waiting" });
  const library = () => loadLibrary([]);
  let asked = 0;
  const ask = async () => (asked++, false);
  const check = openRuns({ runsDir }, { cli: ["t3"], ask }, { library, adapters: [memoryRuns("runner", [memoryRun({ runId: "r-1" })]).adapter, memoryRuns("t3", [t3]).adapter] }).openT3Runs();
  assert.equal(await check.reachable!(), false);
  assert.equal(asked, 1);
  assert.deepEqual((await check.list()).map((r) => [r.run.runId, r.source]), [["t3-open", "t3"]]);
  const none = openRuns({ runsDir }, { cli: null }, { library, adapters: [memoryRuns("runner", [memoryRun({ runId: "r-1" })]).adapter] }).openT3Runs();
  assert.equal(none.reachable, undefined, "no T3 CLI, nothing to ask");
  assert.deepEqual(await none.list(), []);
});

test("openT3Runs lists T3 through its CLI when the caller's adapters leave T3 out, as reachable asks it (#366)", async () => {
  const listed = JSON.stringify([{ runId: "t3-open", workflow: "flow-x", status: "waiting", endedAt: null }]);
  const cli = [process.execPath, "-e", `process.argv.includes("list") ? console.log(${JSON.stringify(listed)}) : process.exit(1)`];
  const runner = memoryRuns("runner", [memoryRun({ runId: "r-1" })]).adapter;
  const check = openRuns({ runsDir: temp("runs") }, { cli, warn: () => {} }, { library: () => loadLibrary([]), adapters: [runner] }).openT3Runs();
  assert.equal(await check.reachable!(), true);
  assert.deepEqual((await check.list()).map((r) => [r.run.runId, r.source]), [["t3-open", "t3"]]);
});
