import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { t3RunFacts } from "../src/handoff.ts";
import { readT3Db, t3LinkedPrs, t3RunInputs } from "../src/server/t3-db.ts";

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
  const inputs = readT3Db(home, (db) => t3RunInputs(db), new Map<string, Record<string, unknown>>());
  assert.deepEqual([...inputs.keys()], ["r1", "r2"]);
  assert.deepEqual(inputs.get("r2"), {});
  const steps = [{ name: "plan", threadId: "th-1" }, { name: "ask", threadId: null }];
  assert.deepEqual(readT3Db(home, (db) => t3LinkedPrs(db, steps), []), [{ step: "plan", url: "https://github.com/o/r/pull/7" }]);
  assert.deepEqual(t3RunFacts(home, "r1", steps), { input: { project: "/repo/app", base: "main" }, linked: [{ step: "plan", url: "https://github.com/o/r/pull/7" }] });
});

test("a missing or unreadable T3 database gives the fallback, and says why when it fails", () => {
  const empty = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  assert.deepEqual(t3RunFacts(empty, "r1", []), { input: null, linked: [] });
  const home = t3Home();
  const errors: string[] = [];
  assert.equal(readT3Db(home, (db) => db.prepare("SELECT * FROM no_such_table").all().length, -1, (e) => errors.push(e.message)), -1);
  assert.match(errors[0], /no such table/);
  // t3RunFacts passes the failure on too, so the CLI can warn instead of only saying the run names no project.
  const broken = mkdtempSync(join(tmpdir(), "flows-t3home-"));
  mkdirSync(join(broken, "userdata"));
  new DatabaseSync(join(broken, "userdata", "statev2.sqlite")).close();
  const heard: string[] = [];
  assert.deepEqual(t3RunFacts(broken, "r1", [], (e) => heard.push(e.message)), { input: null, linked: [] });
  assert.match(heard[0], /no such table: workflow_runs/);
});
