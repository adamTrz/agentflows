import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RunSummary, RunView } from "../src/model/run.ts";
import type { RunAdapter } from "../src/server/run-source.ts";
import { startServer } from "../src/server/server.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
const repo = new URL("..", import.meta.url).pathname;

/** Starts the server on the given adapters and returns a JSON client for it. */
async function serve(t: test.TestContext, runAdapters: RunAdapter[]) {
  const root = mkdtempSync(join(tmpdir(), "flows-root-"));
  cpSync(join(repo, "flows"), join(root, "flows"), { recursive: true });
  const server = startServer({ root, port: 0, workflowsDir: null, t3Cli: null, runAdapters });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  };
  return { call, root };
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
