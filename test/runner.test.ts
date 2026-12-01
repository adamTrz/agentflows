import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileFlow, loadLibrary } from "../src/compiler/compile.ts";
import type { Flow, FlowNode } from "../src/model/flow.ts";
import { cancelRun, claim, readRun as rebuild, type RunDetail } from "../src/runner/runner.ts";
import { simulate } from "../src/sim/run.ts";

const root = new URL("..", import.meta.url).pathname;

const flow = (id: string, start: string[], nodes: FlowNode[], edges: [string, string, string][]): Flow => ({
  format: "agentflows/v1",
  id,
  name: id,
  version: 1,
  inputs: [{ id: "project", required: true }],
  project: "{{input.project}}",
  start,
  nodes,
  edges: edges.map(([from, exit, to]) => ({ from, exit, to })),
});
const agentNode = (id: string, extra: Partial<FlowNode> = {}) => ({ id, kind: "agent", name: id, prompt: "work", exits: [{ id: "done", name: "Done" }], ...extra }) as FlowNode;
const end: FlowNode = { id: "end", kind: "end", name: "End" };
const readRun = (runsDir: string, id: string): RunDetail => JSON.parse(readFileSync(join(runsDir, id, "run.json"), "utf8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("T3 compile output is unchanged by the runner's command seam", () => {
  const library = loadLibrary(join(root, "flows"));
  const t3 = compileFlow("live-smoke", library);
  assert.equal(t3.hash, "776ef8327016b6e1");
  assert.deepEqual(compileFlow("live-smoke", library, "t3"), t3);
  const runner = compileFlow("live-smoke", library, "runner").source;
  assert.match(t3.source, /exec\(command/);
  assert.doesNotMatch(runner, /exec\(command/);
  assert.match(runner, /detached: true/);
});

test("a held lock refuses a second runner; cancel kills the command's process group and the run ends cancelled", async () => {
  const project = mkdtempSync(join(tmpdir(), "t3f-proj-"));
  const long = flow("long", ["cmd"], [{ id: "cmd", kind: "command", name: "cmd", command: "sleep 60 & echo $! > child.pid; wait" }, end], [["cmd", "pass", "end"], ["cmd", "fail", "end"]]);
  const library = new Map([["long", long]]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const first = simulate("long", library, { project }, { agents: {} }, runsDir, "c1");
  while (!existsSync(join(project, "child.pid"))) await sleep(50);
  await assert.rejects(simulate("long", library, { project }, { agents: {} }, runsDir, "c1"), /owned by another runner/);
  cancelRun(runsDir, "c1", "changed my mind");
  const detail = await first;
  assert.equal(detail.run.status, "cancelled");
  assert.equal(detail.run.detail, "changed my mind");
  assert.ok(detail.run.endedAt);
  assert.deepEqual(detail.steps.map((s) => [s.name, s.status, s.detail]), [["cmd", "failed", "cancelled"]]);
  const pid = Number(readFileSync(join(project, "child.pid"), "utf8"));
  await sleep(100);
  assert.throws(() => process.kill(pid, 0), "the sleep in the command's process group is dead");
});

test("an agent step past its node timeout fails and the run pauses", async () => {
  const library = new Map([["slow", flow("slow", ["a"], [agentNode("a", { timeout: "1 second" }), end], [["a", "done", "end"]])]]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await simulate("slow", library, { project: "/tmp" }, { agents: { a: [{ exit: "done", message: "late", delayMs: 3000 }] } }, runsDir, "t1");
  assert.equal(detail.run.status, "paused");
  assert.equal(detail.run.endedAt, null);
  assert.match(detail.run.detail ?? "", /timed out after 1 second/);
  assert.equal(detail.steps.find((s) => s.name === "a")?.status, "failed");

  // A resume with no input uses the input the run started with (project is required).
  const resumed = await simulate("slow", library, {}, { agents: { a: [{ exit: "done", message: "ok", delayMs: 5 }] } }, runsDir, "t1");
  assert.equal(resumed.run.status, "completed", String(resumed.run.detail));

  // Cancelling a run that has no runner: the next runner ends it cancelled without running anything.
  const paused = await simulate("slow", library, { project: "/tmp" }, { agents: { a: [{ exit: "done", message: "late", delayMs: 3000 }] } }, runsDir, "t2");
  assert.equal(paused.run.status, "paused");
  cancelRun(runsDir, "t2", "not needed");
  const cancelled = await simulate("slow", library, {}, { agents: {} }, runsDir, "t2");
  assert.deepEqual([cancelled.run.status, cancelled.run.detail], ["cancelled", "not needed"]);
});

test("a Human step past its timeout takes the timeout exit", async () => {
  const human: FlowNode = { id: "q", kind: "human", name: "q", title: "Go?", choices: [{ id: "go", name: "Go" }, { id: "no", name: "No" }], timeout: "1 second" };
  const library = new Map([["asky", flow("asky", ["q"], [human, end, { id: "late", kind: "end", name: "late" }], [["q", "go", "end"], ["q", "no", "end"], ["q", "timeout", "late"]])]]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await simulate("asky", library, { project: "/tmp" }, { agents: {} }, runsDir, "h1");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal((detail.run.result as { ending: string }).ending, "late");
});

test("a claim held by a live process is refused; one left by a dead process is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-claim-"));
  const file = join(dir, "lock");
  assert.equal(claim(file), true);
  assert.equal(claim(file), false);
  writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345 }));
  assert.equal(claim(file), true);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, process.pid);
});

test("at most 3 agent steps run at once; a fourth queues", async () => {
  const ids = ["a", "b", "c", "d"];
  const wide = flow("wide", ids, [...ids.map((id) => agentNode(id)), { id: "all", kind: "join", name: "all" }, end], [...ids.map((id): [string, string, string] => [id, "done", "all"]), ["all", "output", "end"]]);
  const library = new Map([["wide", wide]]);
  const script = { agents: Object.fromEntries(ids.map((id) => [id, [{ exit: "done", message: id, delayMs: 400 }]])) };
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  let most = 0;
  let queued = false;
  const timer = setInterval(() => {
    if (!existsSync(join(runsDir, "w1", "run.json"))) return;
    const agents = readRun(runsDir, "w1").steps.filter((s) => s.kind === "agent" && s.status === "running");
    queued ||= agents.some((s) => s.detail === "queued");
    most = Math.max(most, agents.filter((s) => s.detail !== "queued").length);
  }, 20);
  const detail = await simulate("wide", library, { project: "/tmp" }, script, runsDir, "w1");
  clearInterval(timer);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal(most, 3);
  assert.ok(queued, "the fourth agent showed as queued");

  // A torn run.json is rebuilt from log.jsonl: a resume with no agent answers replays every step.
  writeFileSync(join(runsDir, "w1", "run.json"), '{"run": {"runId"');
  const rebuilt = rebuild(join(runsDir, "w1"))!;
  assert.deepEqual([rebuilt.run.status, rebuilt.run.title, rebuilt.steps.length], ["completed", detail.run.title, 6]);
  const again = await simulate("wide", library, { project: "/tmp" }, { agents: {} }, runsDir, "w1");
  assert.equal(again.run.status, "completed", String(again.run.detail));
  assert.deepEqual(again.steps.map((s) => s.name).sort(), ["a@0", "all", "b@1", "c@2", "d@3", "end"]);
});

test("cancelling a subflow's run leaves the parent's other branch running its command", async () => {
  const project = mkdtempSync(join(tmpdir(), "t3f-proj-"));
  const child = flow("child", ["c"], [{ id: "c", kind: "command", name: "c", command: "sleep 60 & echo $! > child.pid; wait" }, end], [["c", "pass", "end"], ["c", "fail", "end"]]);
  const sub: FlowNode = { id: "sub", kind: "subflow", name: "sub", flow: "child" } as FlowNode;
  const sibling: FlowNode = { id: "b", kind: "command", name: "b", command: "sleep 1; echo ok" };
  const parent = flow("parent", ["sub", "b"], [sub, sibling, end], [["sub", "end", "end"], ["b", "pass", "end"], ["b", "fail", "end"]]);
  const library = new Map([["child", child], ["parent", parent]]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const run = simulate("parent", library, { project }, { agents: {} }, runsDir, "p1");
  while (!existsSync(join(project, "child.pid"))) await sleep(50);
  cancelRun(runsDir, readdirSync(runsDir).find((d) => d.startsWith("p1."))!, "only the child");
  const detail = await run;
  const b = detail.steps.find((s) => s.name.startsWith("b"));
  assert.ok(!(b?.status === "completed" && (b.result as { code: number }).code !== 0), `the sibling command was not killed: ${JSON.stringify(b)}`);
});

test("a command step past its node timeout takes the fail exit on the runner", async () => {
  const slow = flow("slowcmd", ["c"], [{ id: "c", kind: "command", name: "c", command: "sleep 5", timeout: "1 second" } as FlowNode, end, { id: "failed", kind: "end", name: "failed" }], [["c", "pass", "end"], ["c", "fail", "failed"]]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const started = Date.now();
  const detail = await simulate("slowcmd", new Map([["slowcmd", slow]]), { project: "/tmp" }, { agents: {} }, runsDir, "tc1");
  assert.ok(Date.now() - started < 4000, "the command was killed at the timeout");
  assert.equal((detail.run.result as { ending: string }).ending, "failed");
  assert.match(String((detail.steps.find((s) => s.name === "c")!.result as { output: string }).output), /timed out after 1 second/);
});

test("a claim whose pid is alive but started later than the claim is taken over", () => {
  const file = join(mkdtempSync(join(tmpdir(), "t3f-claim-")), "lock");
  writeFileSync(file, JSON.stringify({ pid: process.pid, start: 0 }));
  assert.equal(claim(file), true);
  assert.notEqual(JSON.parse(readFileSync(file, "utf8")).start, 0);
  assert.equal(claim(file), false);
});

test("a step the log finished after the last run.json save is read back as finished", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-run-"));
  const step = { name: "a", kind: "agent", status: "completed", attempts: 1, detail: null, threadId: null, result: "done", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:02.000Z" };
  writeFileSync(join(dir, "run.json"), JSON.stringify({ run: { runId: "x", status: "running", updatedAt: "2026-01-01T00:00:01.000Z" }, steps: [{ ...step, status: "running", result: null }] }));
  writeFileSync(join(dir, "log.jsonl"), [{ at: "2026-01-01T00:00:00.500Z", event: "step_started", step: "a", entry: { ...step, status: "running" } }, { at: "2026-01-01T00:00:02.000Z", event: "step_completed", step: "a", entry: step }].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.deepEqual(rebuild(dir)!.steps.map((s) => [s.name, s.status]), [["a", "completed"]]);
});
