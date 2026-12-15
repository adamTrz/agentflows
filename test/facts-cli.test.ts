import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { duration, readFacts, renderFacts } from "../src/facts-cli.ts";

const repo = new URL("..", import.meta.url).pathname;
// Sim runs recorded by test/fixtures/run-facts/record.ts, and sim save's run with a subflow run.
const runs = join(repo, "test", "fixtures", "run-facts", "runs");
const withSubflow = join(repo, "test", "fixtures", "sim-save", "runs");

const facts = (args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "facts", ...args], (e, stdout, stderr) => done({ code: e ? Number(e.code ?? 1) : 0, out: stdout, err: stderr })),
  );

test("agentflows facts prints a short summary: the ending, the time, then only the facts that say something, each with its step", async () => {
  const { code, out } = await facts(["finished", "--runs", runs]);
  assert.equal(code, 0);
  const lines = out.trimEnd().split("\n");
  assert.equal(lines[0], "finished (flow-facts): ended at shipped");
  assert.match(lines[1], /^ {2}time: \d+ ms in all; agents \d+ ms, waiting on a person \d+ ms$/);
  assert.deepEqual(lines.slice(2), [
    "  loops: draft ran 2 times, review ran 2 times",
    "  failed attempt: build: the agent's turn was cut short: refusal",
    "  correction prompts: draft#2, 1",
    "  rejected: review answered reject: It misses the empty-string case.",
  ]);
  assert.match((await facts(["failed", "--runs", runs])).out, /^failed \(flow-facts\): failed in build \(paused\): timed out after 30 minutes\n/);
  assert.match((await facts(["cancelled", "--runs", runs])).out, /^cancelled \(flow-facts\): cancelled in review: cancelled from the terminal\n/);
});

test("agentflows facts --json prints every fact, versioned, with the subflow runs' facts after the run's", async () => {
  const { code, out } = await facts(["run-loop", "--json", "--runs", withSubflow]);
  assert.equal(code, 0);
  const json = JSON.parse(out);
  assert.equal(json.version, 1);
  assert.deepEqual(json.run.ending, { kind: "end", node: "shipped", message: "Shipped after one retry." });
  assert.deepEqual(json.run.visits.find((v: { node: string }) => v.node === "draft"), { node: "draft", count: 2, steps: ["draft", "draft#2"] });
  assert.deepEqual(json.subflows.map((f: { runId: string }) => f.runId), ["run-loop.sub"]);
  assert.deepEqual(json, JSON.parse(JSON.stringify({ version: 1, ...readFacts(withSubflow, "run-loop") })));
  assert.match(renderFacts(readFacts(withSubflow, "run-loop")), /\nsubflow run-loop\.sub \(flow-check\): ended at pass\n/);
});

test("agentflows facts says what's wrong with a run it can't read, and reads nothing outside the runs folder", async () => {
  const missing = await facts(["nope", "--runs", runs]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /^No runner run nope in .*a T3 run keeps its record in T3\. Pass the --root serve uses/);
  const climb = await facts(["../run-facts", "--runs", runs]);
  assert.equal(climb.code, 1);
  assert.match(climb.err, /^"\.\.\/run-facts" is not a run id\.$/m);
  assert.match((await facts(["--runs", runs])).err, /^Which run\? agentflows facts <run> \[--json\]$/m);
});

test("durations read in the largest units that matter", () => {
  assert.deepEqual([duration(850), duration(1500), duration(95_000), duration(120_000), duration(4_000_000), duration(7_200_000)], ["850 ms", "1.5 s", "1 min 35 s", "2 min", "1 h 6 min", "2 h"]);
});
