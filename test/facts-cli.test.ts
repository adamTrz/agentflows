import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { duration, readFacts, renderFacts, tokens } from "../src/facts-cli.ts";

const repo = new URL("..", import.meta.url).pathname;
// Sim runs recorded by test/fixtures/run-facts/record.ts, and sim save's run with a subflow run.
const root = join(repo, "test", "fixtures", "run-facts");
const runs = join(root, "runs");
const subflowRoot = join(repo, "test", "fixtures", "sim-save");
const withSubflow = join(subflowRoot, "runs");

const facts = (args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "facts", ...args], (e, stdout, stderr) => done({ code: e ? Number(e.code ?? 1) : 0, out: stdout, err: stderr })),
  );

test("agentflows facts prints a short summary: the ending, the time, then only the facts that say something, each with its step", async () => {
  const { code, out } = await facts(["finished", "--root", root]);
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
  assert.match((await facts(["failed", "--root", root])).out, /^failed \(flow-facts\): failed in build \(paused\): timed out after 30 minutes\n/);
  assert.match((await facts(["cancelled", "--root", root])).out, /^cancelled \(flow-facts\): cancelled in review: cancelled from the terminal\n/);
});

test("agentflows facts --json prints every fact, versioned, with the subflow runs' facts after the run's", async () => {
  const { code, out } = await facts(["run-loop", "--json", "--root", subflowRoot]);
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
  const missing = await facts(["nope", "--root", root]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /^No runner run nope in .*a T3 run keeps its record in T3\. Pass the --root serve uses/);
  const climb = await facts(["../run-facts", "--root", root]);
  assert.equal(climb.code, 1);
  assert.match(climb.err, /^"\.\.\/run-facts" is not a run id\.$/m);
  assert.match((await facts(["--root", root])).err, /^Which run\? agentflows facts <run> \[--json\]$/m);
  // Reads only: a mistyped data folder isn't created.
  const typo = join(mkdtempSync(join(tmpdir(), "flows-facts-")), "agentflow");
  assert.equal((await facts(["finished", "--root", typo])).code, 1);
  assert.equal(existsSync(typo), false);
});

test("the plain form names each permission question's step, who answered it and how long a person took", () => {
  const report = readFacts(runs, "finished");
  report.run.permissions = [
    { step: "build/permission-1", title: "Run rm -rf build", allowed: false, by: "person", waitedMs: 95_000 },
    { step: "build/attempt-2", title: "Read src", allowed: true, by: "auto", waitedMs: null },
  ];
  assert.match(renderFacts(report), /\n {2}permission: build\/permission-1 Run rm -rf build, denied by person after 1 min 35 s\n {2}permission: build\/attempt-2 Read src, allowed by auto$/);
});

test("durations read in the largest units that matter", () => {
  assert.deepEqual([duration(850), duration(1500), duration(59_960), duration(95_000), duration(120_000), duration(4_000_000), duration(7_200_000)], ["850 ms", "1.5 s", "1 min", "1 min 35 s", "2 min", "1 h 6 min", "2 h"]);
  assert.deepEqual([tokens(950), tokens(1234), tokens(999_960), tokens(2_500_000)], ["950", "1.2k", "1M", "2.5M"]);
});
