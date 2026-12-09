import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { RunDetail } from "../src/model/run.ts";
import type { SimScript } from "../src/sim/run.ts";
import { simFromRun, writeSimScript } from "../src/sim/save.ts";
import { agentNode, done, fail, flowOf, run, toGaveUp, toOk } from "./retry-flows.ts";

const repo = new URL("..", import.meta.url).pathname;
const fixture = join(repo, "test", "fixtures", "sim-save");

/** A copy of the fixture's runs folder, so a test can add runs to it. */
function runsCopy() {
  const runs = mkdtempSync(join(tmpdir(), "flows-sim-save-"));
  cpSync(join(fixture, "runs"), runs, { recursive: true });
  return runs;
}

/** Writes a one-step run with this status and agent step. */
function writeRun(runs: string, runId: string, status: string, step: Record<string, unknown> = {}) {
  mkdirSync(join(runs, runId));
  const run = { runId, workflow: "flow-loop", version: 1, title: "Loop", status, detail: null, result: null, parentRunId: null, parentStep: null, startedAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", endedAt: null };
  const steps = [{ name: "draft", kind: "agent", status: "completed", attempts: 1, detail: null, threadId: null, result: { value: { exit: "ok", message: "Done." } }, startedAt: "2026-12-01T10:00:01.000Z", endedAt: null, ...step }];
  writeFileSync(join(runs, runId, "run.json"), JSON.stringify({ run, steps }));
}

test("a run's agent answers become its flow's sim script, per node in visit order, subflow runs included", () => {
  const { flowId, script } = simFromRun(join(fixture, "runs"), "run-loop");
  assert.equal(flowId, "loop");
  assert.deepEqual(script, {
    agents: {
      draft: [
        { exit: "retry", message: "First draft misses the edge case." },
        { exit: "ok", message: "Second draft handles it." },
        { exit: "ok", message: "Child draft, after the parent's two." },
      ],
      check: [{ exit: "pass", message: "checked" }],
      polish: [{ exit: "done", message: "Shipped after one retry." }],
    },
  });
});

test("a run with an agent step that has no answer is refused, and a look-alike run id is not taken for a child", () => {
  const runs = runsCopy();
  writeRun(runs, "run-failed", "stopped", { status: "failed", result: null });
  assert.throws(() => simFromRun(runs, "run-failed"), /^Error: run run-failed has agent steps with no answer to replay, so a replay can't reach its ending: run-failed\/draft \(failed\)$/);
  writeRun(runs, "run-stopped", "stopped");
  writeRun(runs, "run-stopped.other", "completed", { result: { value: { exit: "retry", message: "Not a child." } } });
  assert.deepEqual(simFromRun(runs, "run-stopped").script, { agents: { draft: [{ exit: "ok", message: "Done." }] } });
});

test("two visits of one node in the same millisecond are refused, since their replay order is unknown", () => {
  const runs = runsCopy();
  writeRun(runs, "run-tie", "completed");
  const file = join(runs, "run-tie", "run.json");
  const detail = JSON.parse(readFileSync(file, "utf8"));
  detail.steps.push({ ...detail.steps[0], name: "draft#2" });
  writeFileSync(file, JSON.stringify(detail));
  assert.throws(() => simFromRun(runs, "run-tie"), /^Error: run run-tie visited a node twice in the same millisecond, so the order to replay its answers is unknown: run-tie\/draft#2$/);
});

test("only a finished run can be saved", () => {
  const runs = runsCopy();
  for (const status of ["running", "waiting", "paused", "cancelled"]) writeRun(runs, `run-${status}`, status);
  for (const status of ["running", "waiting", "paused"]) assert.throws(() => simFromRun(runs, `run-${status}`), new RegExp(`^Error: run run-${status} is ${status}; save it once it has finished$`));
  assert.throws(() => simFromRun(runs, "run-cancelled"), /^Error: run run-cancelled was cancelled, so a replay can't reach its ending$/);
  assert.throws(() => simFromRun(runs, "nope"), /^Error: no run "nope" in /);
});

test("writing a sim script refuses to replace an existing file unless forced", () => {
  const file = join(mkdtempSync(join(tmpdir(), "flows-sim-save-")), "sims", "loop.sim.json");
  writeSimScript(file, { agents: { draft: [{ exit: "ok", message: "one" }] } }, false);
  assert.throws(() => writeSimScript(file, { agents: {} }, false), new RegExp(`^Error: ${file} exists; pass --force to replace it$`));
  assert.match(readFileSync(file, "utf8"), /"one"/);
  writeSimScript(file, { agents: {} }, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { agents: {} });
});

const inRepo = (args: string[], cwd: string, data: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], { cwd, env: { ...process.env, AGENTFLOWS_HOME: data, T3CODE_HOME: mkdtempSync(join(tmpdir(), "flows-t3home-")) } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
    ),
  );

test("sim save writes the project's sim script from a run, refuses to overwrite it without --force, and sim replays it to the same ending", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  cpSync(join(fixture, "flows"), join(root, ".agentflows", "flows"), { recursive: true });
  const sims = join(root, ".agentflows", "sims");
  mkdirSync(sims);
  // The old script retries until the flow gives up, so only the saved one reaches "shipped".
  writeFileSync(join(sims, "loop.sim.json"), JSON.stringify({ agents: { draft: [{ exit: "retry", message: "again" }] } }));
  const data = join(mkdtempSync(join(tmpdir(), "flows-home-")), "data");
  const runs = join(data, "runs");
  cpSync(join(fixture, "runs"), runs, { recursive: true });

  const refused = await inRepo(["sim", "save", "run-loop"], root, data);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, new RegExp(`${join(sims, "loop.sim.json")} exists; pass --force to replace it`));
  assert.match(readFileSync(join(sims, "loop.sim.json"), "utf8"), /"again"/);

  const saved = await inRepo(["sim", "save", "run-loop", "--force"], root, data);
  assert.equal(saved.code, 0, saved.out);
  assert.match(saved.out, new RegExp(`^wrote ${join(sims, "loop.sim.json")}$`, "m"));
  assert.deepEqual(JSON.parse(readFileSync(join(sims, "loop.sim.json"), "utf8")), simFromRun(join(fixture, "runs"), "run-loop").script);

  const original = JSON.parse(readFileSync(join(fixture, "runs", "run-loop", "run.json"), "utf8")).run.result;
  const replay = await inRepo(["sim", "loop", "--run-id", "replay", "--input", `project=${root}`, "--trust"], root, data);
  assert.equal(replay.code, 0, replay.out);
  assert.deepEqual(JSON.parse(readFileSync(join(runs, "replay", "run.json"), "utf8")).run.result, original);

  // "save" is reserved as sim's first argument, even when a flow has that id.
  const flow = JSON.parse(readFileSync(join(fixture, "flows", "loop.flow.json"), "utf8"));
  writeFileSync(join(root, ".agentflows", "flows", "save.flow.json"), JSON.stringify({ ...flow, id: "save" }));
  const reserved = await inRepo(["sim", "save"], root, data);
  assert.equal(reserved.code, 1, reserved.out);
  assert.match(reserved.out, /Which run\? agentflows sim save <run>/);

  const out = join(root, "elsewhere.sim.json");
  const elsewhere = await inRepo(["sim", "save", "run-loop", "--out", out], root, data);
  assert.equal(elsewhere.code, 0, elsewhere.out);
  assert.match(readFileSync(out, "utf8"), /"Second draft handles it\."/);
});

test("sim save refuses to put a built-in flow's script in the project's sims, since sim reads those only for project flows, but saves it with --out", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, ".agentflows", "flows"), { recursive: true });
  const data = join(mkdtempSync(join(tmpdir(), "flows-home-")), "data");
  const runs = join(data, "runs");
  mkdirSync(runs, { recursive: true });
  writeRun(runs, "run-builtin", "completed");
  const file = join(runs, "run-builtin", "run.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...saved, run: { ...saved.run, workflow: "flow-ticket-to-fix" } }));

  const refused = await inRepo(["sim", "save", "run-builtin"], root, data);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /ticket-to-fix is a built-in flow \(.*ticket-to-fix\.flow\.json\).*pass --out <path>/);
  assert.equal(existsSync(join(root, ".agentflows", "sims", "ticket-to-fix.sim.json")), false);

  const out = join(root, "ticket-to-fix.sim.json");
  const elsewhere = await inRepo(["sim", "save", "run-builtin", "--out", out], root, data);
  assert.equal(elsewhere.code, 0, elsewhere.out);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), { agents: { draft: [{ exit: "ok", message: "Done." }] } });
});

test("sim save names a project flow file that doesn't load, rather than saying the flow is not in the project", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  const flows = join(root, ".agentflows", "flows");
  mkdirSync(flows, { recursive: true });
  writeFileSync(join(flows, "loop.flow.json"), "{ not json");
  const data = join(mkdtempSync(join(tmpdir(), "flows-home-")), "data");
  const runs = join(data, "runs");
  cpSync(join(fixture, "runs"), runs, { recursive: true });

  const broken = await inRepo(["sim", "save", "run-loop"], root, data);
  assert.equal(broken.code, 1, broken.out);
  assert.match(broken.out, new RegExp(`loop is a project flow, but ${join(flows, "loop.flow.json")} doesn't load: .*JSON.*Fix it`));
  assert.doesNotMatch(broken.out, /not a flow in this project/);
  assert.equal(existsSync(join(root, ".agentflows", "sims", "loop.sim.json")), false);

  const missing = join(mkdtempSync(join(tmpdir(), "flows-repo-")), "repo");
  mkdirSync(join(missing, ".agentflows", "flows"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: missing, stdio: "ignore" });
  const absent = await inRepo(["sim", "save", "run-loop"], realpathSync(missing), data);
  assert.equal(absent.code, 1, absent.out);
  assert.match(absent.out, /loop is not a flow in this project/);
});

test("failed attempts are saved as fail answers in visit order, so the replay takes the same retries and reaches the same ending", async () => {
  const runs = mkdtempSync(join(tmpdir(), "flows-sim-save-runs-"));
  const shape = (d: RunDetail) => d.steps.map((s) => [s.name, s.status]);
  const saved = (error: string) => ({ fail: error, exit: "", message: "" });
  const wired = flowOf(agentNode({ retries: 1 }), [toOk, toGaveUp]);
  // With no failed exit wired, the last attempt runs bare (#74): here it is the one that succeeds.
  const unwired = flowOf(agentNode({ retries: 2 }), [toOk]);

  // Failed, then retried and done; failed on every attempt, so the run took the failed exit; and #200's shape, unwired.
  const cases: [string, Flow, SimScript["agents"][string], SimScript["agents"][string], string][] = [
    ["retried", wired, [fail("first broke"), done("second worked")], [saved("first broke"), { exit: "done", message: "second worked" }], "ok"],
    ["gave-up", wired, [fail("boom"), fail("boom again")], [saved("boom"), saved("boom again")], "gave-up"],
    ["unwired", unwired, [fail("first broke"), fail("second broke"), done("third worked")], [saved("first broke"), saved("second broke"), { exit: "done", message: "third worked" }], "ok"],
  ];
  for (const [runId, flow, answers, expected, ending] of cases) {
    const original = await run(flow, { agents: { try: answers } }, runs, runId);
    assert.equal(original.run.status, "completed", String(original.run.detail));
    assert.equal((original.run.result as { ending: string }).ending, ending);
    const { script } = simFromRun(runs, runId);
    assert.deepEqual(script, { agents: { try: expected } }, runId);
    const replay = await run(flow, script, runs, `${runId}-replay`);
    assert.deepEqual(replay.run.result, original.run.result, runId);
    assert.deepEqual(shape(replay), shape(original), runId);
  }
});

test("unwired, a bare last attempt that paused the run is saved by its resumed answer, so the replay ends the same without pausing", async () => {
  const runs = mkdtempSync(join(tmpdir(), "flows-sim-save-runs-"));
  const flow = flowOf(agentNode({ retries: 1 }), [toOk]);
  const paused = await run(flow, { agents: { try: [fail("one"), fail("two")] } }, runs, "r1");
  assert.equal(paused.run.status, "paused");
  assert.throws(() => simFromRun(runs, "r1"), /is paused; save it once it has finished/);
  const resumed = await run(flow, { agents: { try: [done("three")] } }, runs, "r1");
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));

  // The resume ran the bare attempt again under the same step name, so its journal keeps only the answer that finished.
  const { script } = simFromRun(runs, "r1");
  assert.deepEqual(script, { agents: { try: [{ fail: "one", exit: "", message: "" }, { exit: "done", message: "three" }] } });
  const replay = await run(flow, script, runs, "r1-replay");
  assert.equal(replay.run.status, "completed", String(replay.run.detail));
  assert.deepEqual(replay.run.result, resumed.run.result);
  assert.deepEqual(
    replay.steps.map((s) => [s.name, s.status]),
    resumed.steps.map((s) => [s.name, s.status]),
  );
});
