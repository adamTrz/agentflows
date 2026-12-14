import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readT3Db, sqliteModule, t3LinkedPrs, t3RunInputs, t3StepCosts } from "../src/runs/t3-db.ts";

const { DatabaseSync } = sqliteModule();

/** A T3 home whose database holds two Flows runs, one other workflow run, and a PR linked to one thread. */
function t3Home() {
  const home = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  mkdirSync(join(home, "userdata"));
  const db = new DatabaseSync(join(home, "userdata", "statev2.sqlite"));
  db.exec("CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, input_json TEXT); CREATE TABLE projection_thread_pull_requests (thread_id TEXT, url TEXT);");
  const run = db.prepare("INSERT INTO workflow_runs VALUES (?, ?, ?)");
  run.run("r1", "flow-investigate-and-decide", JSON.stringify({ project: "/repo/app", base: "main" }));
  run.run("r2", "flow-ship", null);
  run.run("r3", "other", JSON.stringify({ project: "/elsewhere" }));
  db.prepare("INSERT INTO projection_thread_pull_requests VALUES (?, ?)").run("th-1", "https://github.com/o/r/pull/7");
  db.close();
  return home;
}

test("serve and the hand-off read T3's run inputs and linked PRs through one reader", () => {
  const home = t3Home();
  const inputs = readT3Db(home, (db) => t3RunInputs(db), new Map());
  assert.deepEqual([...inputs.keys()], ["r1", "r2"]);
  assert.deepEqual(inputs.get("r2"), {});
  const steps = [{ name: "plan", threadId: "th-1" }, { name: "ask", threadId: null }];
  assert.deepEqual(readT3Db(home, (db) => t3LinkedPrs(db, steps), []), [{ step: "plan", url: "https://github.com/o/r/pull/7" }]);
  assert.deepEqual(readT3Db(home, (db) => t3RunInputs(db, "r1"), new Map()), new Map([["r1", { project: "/repo/app", base: "main" }]]));
});

test("a missing or unreadable T3 database gives the fallback, and says why when it fails", () => {
  const empty = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  assert.equal(readT3Db(empty, (db) => t3RunInputs(db), null), null);
  const home = t3Home();
  const errors: string[] = [];
  assert.equal(readT3Db(home, (db) => db.prepare("SELECT * FROM no_such_table").all().length, -1, (e) => errors.push(e.message)), -1);
  assert.match(errors[0], /no such table/);
  // A database with no tables passes the failure on too, so the CLI can warn instead of only saying the run names no project.
  const broken = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  mkdirSync(join(broken, "userdata"));
  new DatabaseSync(join(broken, "userdata", "statev2.sqlite")).close();
  const heard: string[] = [];
  assert.equal(readT3Db(broken, (db) => t3RunInputs(db), null, (e) => heard.push(e.message)), null);
  assert.match(heard[0], /no such table: workflow_runs/);
});

test("T3's token use is read per run, its subflow runs included, once per agent thread and only for threads with turns (#381)", () => {
  const home = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  mkdirSync(join(home, "userdata"));
  const db = new DatabaseSync(join(home, "userdata", "statev2.sqlite"));
  db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, parent_run_id TEXT);
    CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, started_at TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT, thread_id TEXT, started_at TEXT, payload_json TEXT);`);
  const run = db.prepare("INSERT INTO workflow_runs VALUES (?, ?, ?)");
  run.run("r1", "flow-ship", null);
  run.run("r1-child", "flow-build", "r1");
  run.run("r2", "flow-ship", null);
  const step = db.prepare("INSERT INTO workflow_steps VALUES (?, ?, ?, ?, ?)");
  step.run("r1", "plan", "agent", "th-plan", "2026-12-01T10:00:00Z");
  // A later step that continues the plan's thread counts with the step that opened it.
  step.run("r1", "plan-again", "agent", "th-plan", "2026-12-01T10:05:00Z");
  step.run("r1", "ask", "ask", null, "2026-12-01T10:06:00Z");
  step.run("r1-child", "build", "agent", "th-build", "2026-12-01T10:10:00Z");
  step.run("r2", "plan", "agent", "th-idle", "2026-12-01T11:00:00Z");
  const turn = db.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?)");
  const usage = (inputTokens: number, outputTokens: number) => JSON.stringify({ turnTokenUsage: { usageStatus: "complete", inputTokens, outputTokens } });
  turn.run("t1", "th-plan", "2026-12-01T10:00:01Z", usage(1000, 100));
  turn.run("t2", "th-plan", "2026-12-01T10:05:01Z", usage(2000, 200));
  turn.run("t3", "th-build", "2026-12-01T10:10:01Z", usage(500_000, 5000));
  // A turn still running has reported no tokens yet, so it doesn't count as a turn.
  turn.run("t4", "th-build", "2026-12-01T10:12:01Z", JSON.stringify({}));
  turn.run("t5", "th-idle", "2026-12-01T11:00:01Z", JSON.stringify({}));
  db.close();

  const costs = readT3Db(home, (d) => t3StepCosts(d, ["r1", "r2", "r-unknown"]), new Map());
  assert.deepEqual(Object.fromEntries(costs), {
    r1: [
      { runId: "r1", step: "plan", turns: 2, inputTokens: 3000, outputTokens: 300, totalTokens: 3300, cost: null },
      { runId: "r1-child", step: "build", turns: 1, inputTokens: 500_000, outputTokens: 5000, totalTokens: 505_000, cost: null },
    ],
    r2: [],
    "r-unknown": [],
  });
});

test("loading node:sqlite prints no experimental warning, and other warnings still print (#445)", () => {
  const code = `import("${new URL("../src/runs/t3-db.ts", import.meta.url).href}").then((m) => { m.sqliteModule(); process.emitWarning("another one", "ExperimentalWarning"); });`;
  const out = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stderr, /SQLite/);
  assert.match(out.stderr, /ExperimentalWarning: another one/);
  assert.equal(typeof sqliteModule().DatabaseSync, "function");
});
