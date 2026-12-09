// A condition's `matches` regex (#195): it routes as before, a pattern that backtracks without end stops at the
// interpreter's time limit and fails its step, and a pattern that does not compile is refused at validate time.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { checkReadiness, validateFlow } from "../src/model/validate.ts";
import { simulate } from "../src/sim/run.ts";

const project = mkdtempSync(join(tmpdir(), "t3f-matches-project-"));

const gate = (matches: string): Flow => ({
  format: "agentflows/v1",
  id: "gate",
  name: "Gate",
  version: 1,
  inputs: [],
  project,
  start: ["review"],
  nodes: [
    { id: "review", kind: "agent", name: "Review", prompt: "Review it.", exits: [{ id: "done", name: "Done" }] },
    { id: "check", kind: "condition", name: "Check", rules: [{ exit: "approved", name: "Approved", matches }] },
    { id: "merge", kind: "end", name: "Merge" },
    { id: "rework", kind: "end", name: "Rework" },
  ],
  edges: [
    { from: "review", exit: "done", to: "check" },
    { from: "check", exit: "approved", to: "merge" },
    { from: "check", exit: "otherwise", to: "rework" },
  ],
});

const runGate = (matches: string, message: string) => {
  const flow = gate(matches);
  return simulate(flow.id, new Map([[flow.id, flow]]), {}, { agents: { review: [{ exit: "done", message, delayMs: 1 }] } }, mkdtempSync(join(tmpdir(), "t3f-matches-runs-")), "m1");
};

test("a condition rule's matches pattern picks its exit when the message matches, and otherwise when it does not", async () => {
  const hit = await runGate("^LGTM\\b", "LGTM, ship it");
  assert.equal(hit.run.status, "completed", String(hit.run.detail));
  assert.deepEqual(hit.run.result, { ending: "merge", message: "LGTM, ship it" });
  const miss = await runGate("^LGTM\\b", "needs work");
  assert.equal(miss.run.status, "completed", String(miss.run.detail));
  assert.deepEqual(miss.run.result, { ending: "rework", message: "needs work" });
});

// The pattern needs about 2^40 backtracking steps on this message, hours of work, so only the guard ends it.
test("a matches pattern that backtracks without end is stopped at the time limit and fails its step with a clear error", { timeout: 15_000 }, async () => {
  const started = Date.now();
  const detail = await runGate("^(a+)+$", `${"a".repeat(40)}!`);
  assert.ok(Date.now() - started < 10_000, `stopped after ${Date.now() - started} ms`);
  // A failed step pauses the run, as any step failure does on the runner.
  assert.equal(detail.run.status, "paused");
  const check = detail.steps.find((s) => s.name === "check")!;
  assert.equal(check.status, "failed");
  const why = String(check.detail);
  assert.match(why, /rule "Approved": the matches pattern \/\^\(a\+\)\+\$\/ took over 1 s on a 41-character message and was stopped/);
  assert.match(why, /simplify it/);
});

test("a matches pattern that does not compile is refused at validate time", () => {
  const flow = gate("(unclosed");
  assert.deepEqual(
    validateFlow(flow).map((i) => [i.code, i.path]),
    [["invalid_rule_regex", "nodes[1].rules[0].matches"]],
  );
  assert.deepEqual(validateFlow(gate("^LGTM\\b")), []);
  assert.deepEqual(checkReadiness(gate("^LGTM\\b"), new Map()), []);
});
