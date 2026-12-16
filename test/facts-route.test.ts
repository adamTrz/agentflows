// The run page's scorecard reads GET /api/runs/<id>/facts (#438): a runner run's facts as `agentflows facts --json`
// prints them, and a T3 run's from its view, marked as having no journal or transcripts.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, type Home } from "../src/home.ts";
import type { RunAdapter } from "../src/runs/run-source.ts";
import { startServer } from "../src/server/server.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;
const fixtures = join(repo, "test", "fixtures", "run-facts");

async function serve(t: test.TestContext, home: Home, runAdapters?: RunAdapter[]) {
  const server = startServer({ home, workflowsDir: null, t3Cli: null, notify: () => {}, port: 0, token: "test-token", runAdapters });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (path: string, token: string | null = "test-token") => {
    const res = await fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.status, data: await res.json() };
  };
}

const freshHome = () => openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));

test("GET /api/runs/<id>/facts serves a runner run's facts as facts --json prints them, journal and transcripts recorded", async (t) => {
  const home = freshHome();
  cpSync(join(fixtures, "runs"), home.runsDir, { recursive: true });
  const get = await serve(t, home);
  const { status, data } = await get("/api/runs/finished/facts");
  assert.equal(status, 200);
  assert.deepEqual(data, { run: JSON.parse(readFileSync(join(fixtures, "finished.facts.json"), "utf8")).run, source: "sim", recorded: { journal: true, transcripts: true } });
  assert.deepEqual((await get("/api/runs/failed/facts")).data.run.ending, { kind: "failed", status: "paused", step: "build", error: "timed out after 30 minutes" });
  assert.equal((await get("/api/runs/finished/facts", null)).status, 401);
  assert.equal((await get("/api/runs/nope/facts")).status, 404);
});

test("GET /api/runs/<id>/facts serves a T3 run's facts from its view alone: no journal or transcripts, its error scrubbed", async (t) => {
  const home = freshHome();
  const at = (s: number) => `2026-12-01T10:00:${String(s).padStart(2, "0")}.000Z`;
  const run = memoryRun({ runId: "t3-failed-1", status: "stopped", detail: "Error in /Users/someone/work/repo/x.ts", startedAt: at(0), updatedAt: at(9), endedAt: at(9) }, [
    { name: "plan", kind: "agent", status: "completed", attempts: 1, result: { exit: "done", message: "Planned." }, startedAt: at(0), endedAt: at(4) },
    { name: "build", kind: "agent", status: "failed", attempts: 1, detail: "Cause([Fail(Error: tests failed in /Users/someone/work/repo)])", result: null, startedAt: at(4), endedAt: at(9) },
  ]);
  const get = await serve(t, home, [memoryRuns("t3", [run]).adapter]);
  const { status, data } = await get("/api/runs/t3-failed-1/facts");
  assert.equal(status, 200);
  assert.deepEqual([data.source, data.recorded], ["t3", { journal: false, transcripts: false }]);
  assert.deepEqual(data.run.ending, { kind: "failed", status: "stopped", step: "build", error: "Error in <path>" });
  assert.deepEqual(data.run.failedAttempts, [{ step: "build", attempt: 1, error: "tests failed in <path>" }]);
  assert.equal(data.run.durationMs, 9000);
});
