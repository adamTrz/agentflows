// The run page never loads forever (#378): a missing or unreadable run shows why, with a way back, and a subflow run's
// Cancel cancels its whole run. Repro (sim): start Ticket to fix with verify "sleep 120", answer "Fix it", open the
// Implement chain subflow run and cancel it: the cancel was refused (a subflow run has no runner of its own), and a run
// id the server doesn't have showed "Loading run…" for good, since the page ignored the stream's `problem` events.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import type { RunView } from "../src/model/run.ts";
import { startServer } from "../src/server/server.ts";
import { cancelWording, isNotFound, runBack, runPage, topRunId } from "../web/src/run-page.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));

const detail = (runId: string, parentRunId: string | null = null) => ({ flowId: "implement-chain", run: { runId, parentRunId } }) as unknown as RunView;

test("a run with its flow shows; before its detail comes, it loads", () => {
  assert.deepEqual(runPage("r1", detail("r1"), true, null), { kind: "ready" });
  assert.deepEqual(runPage("r1", undefined, false, null), { kind: "loading" });
});

test("a run the server has no record of shows Run not found with the server's reason, not Loading run…", () => {
  const page = runPage("sim-x.implement", undefined, false, { message: 'No run "sim-x.implement".', notFound: true });
  assert.deepEqual(page, { kind: "problem", title: "Run not found", message: 'No run "sim-x.implement".' });
  const failed = runPage("r1", undefined, false, { message: "run.json is not JSON", notFound: false });
  assert.equal(failed.kind === "problem" && failed.title, "Can't load this run");
});

test("a run whose flow is gone from the library says so instead of loading", () => {
  const page = runPage("r1", detail("r1"), false, null);
  assert.equal(page.kind, "problem");
  assert.match(page.kind === "problem" ? page.message : "", /"implement-chain" is not in the flow library/);
});

test("a detail still held from the run shown before doesn't stand in for this one", () => {
  assert.deepEqual(runPage("parent", detail("parent.implement", "parent"), true, null), { kind: "loading" });
  const page = runPage("parent", detail("parent.implement", "parent"), true, { message: 'No run "parent".', notFound: true });
  assert.equal(page.kind, "problem");
});

test("back goes to the parent run of a subflow run, from its detail or, before it loads, from its id; else to Flows", () => {
  assert.deepEqual(runBack("p.implement", detail("p.implement", "p")), { href: "#/run/p", label: "Parent run" });
  assert.deepEqual(runBack("p.implement.review"), { href: "#/run/p.implement", label: "Parent run" });
  assert.deepEqual(runBack("sim-top"), { href: "#/", label: "Flows" });
  assert.deepEqual(runBack("sim-top", detail("sim-top")), { href: "#/", label: "Flows" });
});

test("a 404, or a problem worded No run, is not found", () => {
  assert.equal(isNotFound(404, "anything"), true);
  assert.equal(isNotFound(null, 'No run "x".'), true);
  assert.equal(isNotFound(500, "T3 CLI not configured"), false);
});

test("a subflow run's Cancel names and cancels the whole run, up to its top-level run", async () => {
  const parents: Record<string, string | null> = { "p.implement.review": "p.implement", "p.implement": "p", p: null };
  assert.equal(await topRunId("p.implement.review", async (id) => parents[id]), "p");
  assert.equal(await topRunId("p", async (id) => parents[id]), "p");
  assert.equal(await topRunId("a", async (id) => (id === "a" ? "b" : "a")), "b", "a loop stops");
  assert.equal(cancelWording(true).label, "Cancel whole run");
  assert.match(cancelWording(true).confirm, /stops the parent run and every subflow/);
  assert.equal(cancelWording(false).label, "Cancel run");
});

test("serve with no T3 CLI answers a missing run's stream with 404 No run, not a T3 CLI error", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "flows-run-page-")));
  mkdirSync(join(dir, "runs"), { recursive: true });
  const server = startServer({ home: openHome(dir), workflowsDir: null, t3Cli: null, notify: () => {}, port: 0, token: "test-token" });
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/api/runs/sim-gone.implement/events`, { headers: { authorization: "Bearer test-token" } });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, 'No run "sim-gone.implement".');
  assert.equal(isNotFound(res.status, body.error), true);
});
