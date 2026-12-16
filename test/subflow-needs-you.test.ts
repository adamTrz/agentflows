// A question open in a subflow's child run shows on the parent run (#480): the run list's `needsYou`, which `wait` stops
// on, the run view's `needsYouIn`, and the parent canvas's Subflow node and summary card.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow, FlowNode } from "../src/model/flow.ts";
import type { RunDetail, RunView } from "../src/model/run.ts";
import { answerQuestion, readRun } from "../src/runner/host.ts";
import { openRuns, questionInChildren, type RunLibrary } from "../src/runs/open-runs.ts";
import { simRuns } from "../src/runs/sim-runs.ts";
import { childWaitingIn } from "../src/runs/child-waiting.ts";
import { summarizeRun } from "../src/server/server.ts";
import { startSim, type SimScript } from "../src/sim/run.ts";
import { topRunsOf } from "../src/runs/t3-runs.ts";
import { nodeRuns } from "../web/src/graph.ts";
import { runSummary } from "../web/src/run-history.ts";

const flowOf = (id: string, start: string[], nodes: FlowNode[], edges: [string, string, string][]): Flow => ({
  format: "agentflows/v1", id, name: id, version: 1, inputs: [], project: "/tmp", start, nodes, edges: edges.map(([from, exit, to]) => ({ from, exit, to })),
});
const inner = flowOf("inner", ["look"], [{ id: "look", kind: "agent", name: "Look", prompt: "Look.", exits: [{ id: "done", name: "Done" }] }, { id: "seen", kind: "end", name: "Seen" }], [["look", "done", "seen"]]);
const outer = flowOf("outer", ["review"], [{ id: "review", kind: "subflow", name: "Review", flow: "inner" }, { id: "end", kind: "end", name: "End" }], [["review", "seen", "end"]]);
const library = new Map([outer, inner].map((f) => [f.id, f]));
const runLibrary = (() => ({ get: (id: string) => library.get(id), sourceOf: () => "built-in", invalid: [] })) as unknown as RunLibrary;
const script: SimScript = { agents: { look: [{ exit: "done", message: "Looked.", delayMs: 50, permissions: [{ title: "Read change.txt", toolKind: "read", input: { path: "/elsewhere/change.txt" } }] }] } };

const read = (runsDir: string, runId: string) => readRun(join(runsDir, runId)) as RunDetail;
async function until<T>(what: string, get: () => T | undefined | false) {
  for (let i = 0; i < 200; i++) {
    const v = get();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`never got ${what}`);
}

test("a permission question in a subflow's child run makes the parent need you, with a link to the question, until it is answered", async (t) => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-needs-you-"));
  const runner = startSim("outer", library, {}, script, runsDir, "p", "approval-required");
  runner.ref();
  // A failed assertion leaves the runner waiting on the question: stop it so the test run ends.
  t.after(() => {
    runner.kill();
    rmSync(runsDir, { recursive: true, force: true });
  });
  const ended = once(runner, "exit");
  const childId = await until("the child run", () => readdirSync(runsDir).find((d) => d.startsWith("p.")));
  await until("the question", () => existsSync(join(runsDir, childId, "run.json")) && read(runsDir, childId).run.status === "waiting");
  assert.equal(read(runsDir, "p").run.status, "running", "the parent itself is not waiting");

  // The run list: the parent needs you, so `wait` stops on it.
  const listed = await simRuns(runsDir).list();
  assert.deepEqual([...listed.childWaiting!], ["p"]);
  const parent = listed.runs.find((r) => r.run.runId === "p")!.run;
  const summary = summarizeRun(parent, { source: "sim", flows: library, input: undefined, project: null, pr: null, ticket: null, childEnded: new Set(), childWaiting: listed.childWaiting, now: Date.now() });
  assert.equal(summary.needsYou, true);

  // The run view links to the question in the child run, under the Subflow step it runs in.
  const runs = openRuns({ runsDir }, { cli: null }, { library: runLibrary });
  const view = await runs.view("p");
  assert.deepEqual(view.needsYouIn, { runId: childId, step: "look/permission-1", title: "look asks permission: Read change.txt", via: { runId: childId, step: "review" } });
  // The canvas marks the Subflow node waiting, and the summary card says the run needs you there.
  assert.equal(nodeRuns(outer, view).get("review")?.status, "waiting");
  assert.deepEqual(runSummary(outer, view), { tone: "wait", kicker: "Needs you", headline: "Review" });

  answerQuestion(runsDir, childId, "look/permission-1", "approve");
  await ended;
  assert.equal(read(runsDir, "p").run.status, "completed");
  assert.equal((await runs.view("p")).needsYouIn, null);
  assert.deepEqual([...(await simRuns(runsDir).list()).childWaiting!], []);
});

test("a sim permission on a mode that approves asks nobody", async (t) => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-needs-you-"));
  const runner = startSim("outer", library, {}, script, runsDir, "q", "full-access");
  runner.ref();
  t.after(() => {
    runner.kill();
    rmSync(runsDir, { recursive: true, force: true });
  });
  await once(runner, "exit");
  assert.equal(read(runsDir, "q").run.status, "completed");
  const child = readdirSync(runsDir).find((d) => d.startsWith("q."))!;
  assert.ok(!read(runsDir, child).steps.some((s) => s.kind === "ask"), "no question was opened");
});

test("the question nearest the top is found through grandchild runs; a loop, an unreadable child and an ended Subflow step cost nothing", async () => {
  type Step = { name: string; kind?: string; status: string; request?: { title: string } };
  const ask: Step = { name: "pick", kind: "ask", status: "running", request: { title: "Pick one" } };
  const sub = (name: string, status = "running"): Step => ({ name, kind: "subflow", status });
  const runs: Record<string, { run: { status: string }; steps: Step[]; children: { runId: string; step: string }[] }> = {
    top: { run: { status: "running" }, steps: [sub("a"), sub("done", "completed"), sub("b")], children: [{ runId: "gone", step: "a" }, { runId: "top.done", step: "done" }, { runId: "top.b", step: "b" }] },
    "top.done": { run: { status: "completed" }, steps: [], children: [] },
    "top.b": { run: { status: "running" }, steps: [sub("loop"), sub("c/start", "completed"), sub("c")], children: [{ runId: "top", step: "loop" }, { runId: "top.b.c", step: "c/start" }] },
    "top.b.c": { run: { status: "waiting" }, steps: [ask], children: [] },
  };
  const reads: string[] = [];
  const readKid = async (id: string) => {
    reads.push(id);
    if (!runs[id]) throw new Error("no run");
    return { ...runs[id], runId: id };
  };
  assert.deepEqual(await questionInChildren({ ...runs.top, runId: "top" }, readKid), { runId: "top.b.c", step: "pick", title: "Pick one", via: { runId: "top.b", step: "b" } });
  assert.deepEqual(reads, ["gone", "top.b", "top.b.c"], "the ended Subflow step's child and the loop back to the top are never read");
  runs["top.b.c"].run.status = "completed";
  assert.equal(await questionInChildren({ ...runs.top, runId: "top" }, readKid), null, "an ended child's question is not open");
});

test("T3 child runs at any depth count for their top-level run", () => {
  const all = [{ runId: "t" }, { runId: "c", parentRunId: "t" }, { runId: "g", parentRunId: "c" }, { runId: "x", parentRunId: "y" }, { runId: "y", parentRunId: "x" }];
  assert.deepEqual([...topRunsOf(all, [all[2]])], ["t"]);
  assert.equal(topRunsOf(all, [all[3]]).size, 1, "a parent loop ends the climb");
});

test("the canvas leaves a Subflow node alone when its child has no open question", () => {
  const detail = { run: { status: "running" }, steps: [{ name: "review", kind: "subflow", status: "running" }], children: [], needsYouIn: null } as unknown as RunView;
  assert.equal(nodeRuns(outer, detail).get("review")?.status, "running");
  assert.equal(runSummary(outer, detail).kicker, "Running");
});

test("the run list counts a waiting child only while the runs above it still run the step that started it", (t) => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-needs-you-"));
  t.after(() => rmSync(runsDir, { recursive: true, force: true }));
  const put = (runId: string, status: string, parent: [string, string] | null, steps: { name: string; status: string }[]) => {
    mkdirSync(join(runsDir, runId));
    writeFileSync(join(runsDir, runId, "run.json"), JSON.stringify({ run: { runId, status, parentRunId: parent?.[0] ?? null, parentStep: parent?.[1] ?? null }, steps }));
  };
  // a: its Subflow step runs, and the grandchild under it waits.
  put("a", "running", null, [{ name: "review", status: "running" }]);
  put("a.review", "running", ["a", "review"], [{ name: "inner", status: "running" }]);
  put("a.review.inner", "waiting", ["a.review", "inner"], []);
  // b: a dead runner left its child waiting, and b went on past the Subflow step.
  put("b", "running", null, [{ name: "review", status: "failed" }, { name: "fix", status: "running" }]);
  put("b.review", "waiting", ["b", "review"], []);
  // c: ended, so its children aren't read.
  put("c", "failed", null, [{ name: "review", status: "running" }]);
  put("c.review", "waiting", ["c", "review"], []);
  // d: a top-level run whose id has a dot is no child of d, though its folder name starts with "d.".
  put("d", "running", null, [{ name: "x", status: "running" }]);
  put("d.x", "waiting", null, []);
  // e: a child folder that can't be read (its log is a folder) is skipped, not an error for the whole list.
  put("e", "running", null, [{ name: "bad", status: "running" }]);
  mkdirSync(join(runsDir, "e.bad", "log.jsonl"), { recursive: true });
  const tops = ["a", "b", "c", "d", "d.x", "e"].map((runId) => ({ run: read(runsDir, runId).run }));
  assert.deepEqual([...childWaitingIn(runsDir, () => true, tops)], ["a"]);
});
