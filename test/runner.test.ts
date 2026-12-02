import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodeIdOfStep, type Flow, type FlowNode } from "../src/model/flow.ts";
import { answerQuestion, readRun } from "../src/runner/host.ts";
import type { RunDetail } from "../src/model/run.ts";
import { cancelRun, lockHolder, orphans, spawnRunner } from "../src/runner/runner.ts";
import { simulate, startSim, type SimScript } from "../src/sim/run.ts";

const agent = (id: string, extra: object = {}): FlowNode => ({ id, kind: "agent", name: id, prompt: "Do it.", exits: [{ id: "done", name: "Done" }], ...extra });
const flowOf = (id: string, start: string[], nodes: FlowNode[], edges: [string, string, string][]): Flow => ({
  format: "agentflows/v1", id, name: id, version: 1, inputs: [], project: "/tmp", start, nodes, edges: edges.map(([from, exit, to]) => ({ from, exit, to })),
});
// a -> b -> ask -> end
const chain = (end = "end-a") =>
  flowOf("chain", ["a"], [agent("a"), agent("b"), { id: "ask", kind: "human", name: "Go on?", title: "Go on?", choices: [{ id: "go", name: "Go" }, { id: "stop", name: "Stop" }] }, { id: end, kind: "end", name: end }], [
    ["a", "done", "b"], ["b", "done", "ask"], ["ask", "go", end], ["ask", "stop", end],
  ]);
const lib = (...flows: Flow[]) => new Map(flows.map((f) => [f.id, f]));
const script = (delays: Record<string, number>): SimScript => ({ agents: Object.fromEntries(Object.entries(delays).map(([id, delayMs]) => [id, [{ exit: "done", message: id, delayMs }]])) });

const read = (runsDir: string, runId: string) => readRun(join(runsDir, runId)) as RunDetail;
const events = (runsDir: string, runId: string) => readFileSync(join(runsDir, runId, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
async function until(runsDir: string, runId: string, ok: (d: RunDetail) => boolean) {
  for (let i = 0; i < 200; i++) {
    const d = existsSync(join(runsDir, runId, "run.json")) ? read(runsDir, runId) : undefined;
    if (d && ok(d)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${runId} never got there: ${JSON.stringify(read(runsDir, runId)?.run)}`);
}
const start = (...args: Parameters<typeof startSim>) => {
  const child = startSim(...args);
  child.ref();
  return once(child, "exit");
};
const kill = async (runsDir: string, runId: string) => {
  const { pid } = JSON.parse(readFileSync(join(runsDir, runId, "lock"), "utf8"));
  process.kill(pid, "SIGKILL");
  while (lockHolder(join(runsDir, runId))) await new Promise((r) => setTimeout(r, 20));
};
const waiting = (d: RunDetail) => d.run.status === "waiting";
const running = (step: string) => (d: RunDetail) => d.steps.some((s) => s.name === step && s.status === "running");

test("a torn run.json is rebuilt from the log, and a torn last log line is skipped", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const done = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "torn");
  await until(runsDir, "torn", waiting);
  answerQuestion(runsDir, "torn", "ask", "go");
  await done;
  const whole = read(runsDir, "torn");
  assert.equal(whole.run.status, "completed");
  assert.equal(whole.run.engine, "runner");
  writeFileSync(join(runsDir, "torn", "run.json"), '{ "run": { "runId": "to');
  appendFileSync(join(runsDir, "torn", "log.jsonl"), '{"at":"2026-01-01","event":"step_sta');
  assert.deepEqual(read(runsDir, "torn"), whole);
});

test("a held lock refuses a second runner, and a dead runner's lock is taken over", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "locked");
  await until(runsDir, "locked", waiting);
  const holder = lockHolder(join(runsDir, "locked"))!;
  const second = spawnRunner(runsDir, "locked");
  second.ref();
  const [code] = await once(second, "exit");
  assert.equal(code, 1);
  assert.match(readFileSync(join(runsDir, "locked", "runner.log"), "utf8"), new RegExp(`held by runner pid ${holder.pid}`));
  assert.equal(lockHolder(join(runsDir, "locked"))?.pid, holder.pid);
  await kill(runsDir, "locked");
  await first;
  assert.ok(existsSync(join(runsDir, "locked", "lock")), "a killed runner leaves its lock behind");
  const third = start("chain", lib(chain()), {}, script({}), runsDir, "locked");
  await until(runsDir, "locked", waiting);
  assert.notEqual(lockHolder(join(runsDir, "locked"))?.pid, holder.pid);
  answerQuestion(runsDir, "locked", "ask", "go");
  await third;
  assert.equal(read(runsDir, "locked").run.status, "completed");
  assert.ok(!existsSync(join(runsDir, "locked", "lock")), "the lock is released when the runner ends");
});

test("a runner killed mid-step resumes: completed steps replay and the running step is redone", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain()), {}, script({ a: 5, b: 3000 }), runsDir, "crash");
  await until(runsDir, "crash", running("b"));
  await kill(runsDir, "crash");
  await first;
  assert.deepEqual(orphans(runsDir), ["crash"], "the server would restart it");
  const second = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "crash");
  await until(runsDir, "crash", waiting);
  assert.deepEqual(orphans(runsDir), [], "a run with a live runner is not an orphan");
  answerQuestion(runsDir, "crash", "ask", "go");
  await second;
  const detail = read(runsDir, "crash");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const started = events(runsDir, "crash").filter((e) => e.event === "step_started").map((e) => e.step);
  assert.deepEqual(started, ["a", "b", "b", "ask", "end-a"]);
  assert.equal(events(runsDir, "crash").filter((e) => e.event === "run_resumed").length, 1);
});

test("a resumed run uses its snapshot, not the edited flow file", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain("end-a")), {}, script({ a: 5, b: 5 }), runsDir, "snap");
  await until(runsDir, "snap", waiting);
  await kill(runsDir, "snap");
  await first;
  const answered = setTimeout(() => answerQuestion(runsDir, "snap", "ask", "go"), 300);
  const detail = await simulate("chain", lib(chain("end-b")), {}, script({}), runsDir, "snap");
  clearTimeout(answered);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal((detail.run.result as { ending: string }).ending, "end-a");
});

test("cancel ends the run with the reason, from a live runner or with none", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const live = start("chain", lib(chain()), {}, script({ a: 5, b: 5000 }), runsDir, "c1");
  await until(runsDir, "c1", running("b"));
  cancelRun(runsDir, "c1", "Not needed any more.");
  await live;
  const detail = read(runsDir, "c1");
  assert.equal(detail.run.status, "cancelled");
  assert.equal(detail.run.detail, "Not needed any more.");
  assert.ok(detail.run.endedAt);
  assert.deepEqual(detail.steps.find((s) => s.name === "b"), { ...detail.steps.find((s) => s.name === "b"), status: "failed", detail: "cancelled" });
  assert.throws(() => cancelRun(runsDir, "c1", "again"), /already ended/);

  const dead = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "c2");
  await until(runsDir, "c2", waiting);
  await kill(runsDir, "c2");
  await dead;
  cancelRun(runsDir, "c2", "Gone.");
  const ended = await until(runsDir, "c2", (d) => d.run.status === "cancelled");
  assert.equal(ended.run.detail, "Gone.");
});

test("a node timeout fails the agent step and pauses the run; an unanswered timed question takes its timeout exit", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const slow = flowOf("slow", ["a"], [agent("a", { timeout: "1 second" }), { id: "end", kind: "end", name: "End" }], [["a", "done", "end"]]);
  const detail = await simulate("slow", lib(slow), {}, script({ a: 5000 }), runsDir, "slow");
  assert.equal(detail.run.status, "paused");
  assert.equal(detail.run.endedAt, null);
  const step = detail.steps.find((s) => s.name === "a")!;
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /timed out after 1 second/);
  assert.deepEqual(orphans(runsDir), [], "a paused run waits for a person");

  const quiet = flowOf("quiet", ["q"], [
    { id: "q", kind: "human", name: "Q", title: "Q?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }], timeout: "1 second" },
    { id: "late", kind: "end", name: "Late" },
    { id: "fine", kind: "end", name: "Fine" },
  ], [["q", "timeout", "late"], ["q", "yes", "fine"], ["q", "no", "fine"]]);
  const asked = await simulate("quiet", lib(quiet), {}, script({}), runsDir, "quiet");
  assert.equal(asked.run.status, "completed", String(asked.run.detail));
  assert.equal((asked.run.result as { ending: string }).ending, "late");
});

test("at most 3 agent steps run at once; a fourth is queued until one ends", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const ids = ["a", "b", "c", "d"];
  const wide = flowOf("wide", ids, [...ids.map((id) => agent(id)), { id: "j", kind: "join", name: "Join" }, { id: "end", kind: "end", name: "End" }], [
    ...ids.map((id): [string, string, string] => [id, "done", "j"]), ["j", "output", "end"],
  ]);
  const detail = await simulate("wide", lib(wide), {}, script({ a: 600, b: 600, c: 600, d: 600 }), runsDir, "wide");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const log = events(runsDir, "wide");
  const queued = log.filter((e) => e.event === "step_queued");
  assert.equal(queued.length, 1);
  const opened = log.findIndex((e) => e.event === "step_updated" && e.step === queued[0].step && String(e.set.detail).startsWith("Do it."));
  const firstDone = log.findIndex((e) => e.event === "step_completed" && ids.includes(nodeIdOfStep(e.step)));
  assert.ok(firstDone < opened, "the queued step opened only after another agent step finished");
});

const command = (id: string, cmd: string, extra: object = {}): FlowNode => ({ id, kind: "command", name: id, command: cmd, ...extra });
const gone = async (pid: number) => {
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

test("cancel during a command kills its whole process group", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const pids = join(runsDir, "pids");
  const long = flowOf("long", ["cmd"], [command("cmd", `echo $$ > ${pids}; sleep 600 & echo $! >> ${pids}; wait`), { id: "end", kind: "end", name: "End" }], [
    ["cmd", "pass", "end"], ["cmd", "fail", "end"],
  ]);
  const live = start("long", lib(long), {}, script({}), runsDir, "long");
  await until(runsDir, "long", (d) => running("cmd")(d) && existsSync(pids) && readFileSync(pids, "utf8").trim().split("\n").length === 2);
  const group = readFileSync(pids, "utf8").trim().split("\n").map(Number);
  cancelRun(runsDir, "long", "Stop it.");
  for (const pid of group) assert.ok(await gone(pid), `pid ${pid} of the command's group is still alive`);
  await live;
  const detail = read(runsDir, "long");
  assert.equal(detail.run.status, "cancelled");
  assert.equal(detail.steps.find((s) => s.name === "cmd")?.detail, "cancelled");
});

test("a command timeout takes the fail exit with a timed out line", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const slow = flowOf("slow-cmd", ["cmd"], [command("cmd", "echo started; sleep 60", { timeout: "1 second" }), { id: "passed", kind: "end", name: "Passed" }, { id: "failed", kind: "end", name: "Failed" }], [
    ["cmd", "pass", "passed"], ["cmd", "fail", "failed"],
  ]);
  const detail = await simulate("slow-cmd", lib(slow), {}, script({}), runsDir, "slow-cmd");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const { ending, message } = detail.run.result as { ending: string; message: string };
  assert.equal(ending, "failed");
  assert.match(message, /exit code 1/);
  assert.match(message, /started\n\[timed out after 1 second\]$/);
});

test("a timed-out command ends even when a process that left its group holds the output pipe", { timeout: 15000 }, async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const pid = join(runsDir, "pid");
  const leave = `require("fs").writeFileSync(${JSON.stringify(pid)}, String(require("child_process").spawn("sleep", ["300"], { detached: true, stdio: "inherit" }).pid))`;
  const flow = flowOf("escape", ["cmd"], [command("cmd", `node -e '${leave}'; sleep 60`, { timeout: "1 second" }), { id: "end", kind: "end", name: "End" }], [
    ["cmd", "pass", "end"], ["cmd", "fail", "end"],
  ]);
  const detail = await simulate("escape", lib(flow), {}, script({}), runsDir, "escape");
  process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
  assert.match((detail.run.result as { message: string }).message, /exit code 1\n\n\[timed out after 1 second\]$/);
});
