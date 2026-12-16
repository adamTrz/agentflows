// The run page's scorecard (#438): a run's facts as lines, each linked to its step's node.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { RunFactsJson } from "../src/runs/facts-format.ts";
import { scorecard, stepFact } from "../web/src/scorecard.ts";

const finished = JSON.parse(readFileSync(new URL("./fixtures/run-facts/finished.facts.json", import.meta.url), "utf8")).run as RunFactsJson;
const flow = {
  id: "facts",
  name: "Facts",
  nodes: [
    { id: "draft", kind: "agent", name: "Draft" },
    { id: "review", kind: "human", name: "Review" },
    { id: "build", kind: "agent", name: "Build" },
    { id: "shipped", kind: "end", name: "Shipped" },
  ],
  edges: [],
} as unknown as Flow;
const recorded = { journal: true, transcripts: true };
const source = "runner" as const;

test("a step reads as its node's name plus what its step name adds, and links to the node only when the flow has it", () => {
  assert.deepEqual(stepFact(flow, "draft#2"), { name: "Draft #2", node: "draft" });
  assert.deepEqual(stepFact(flow, "build/attempt-2"), { name: "Build/attempt-2", node: "build" });
  assert.deepEqual(stepFact(flow, "gone"), { name: "gone", node: null });
});

test("a finished run's scorecard: the ending, a summary of what went wrong, then each fact linked to its node", () => {
  const card = scorecard(flow, { run: finished, source, recorded });
  assert.deepEqual(card.ending, { text: "Ended at Shipped", node: "shipped", tone: "good" });
  assert.equal(card.summary, "Took 723 ms · 2 loops · 1 failed attempt · 1 correction prompt · 1 reject");
  assert.equal(card.notRecorded, null);
  assert.deepEqual(
    card.rows.map((r) => r.label),
    ["Time", "Loops", "Failed attempts", "Correction prompts", "Rejects"],
  );
  const row = (label: string) => card.rows.find((r) => r.label === label)!.facts;
  assert.deepEqual(row("Loops"), [
    { text: "Draft ×2", node: "draft" },
    { text: "Review ×2", node: "review" },
  ]);
  assert.deepEqual(row("Failed attempts"), [{ text: "Build: the agent's turn was cut short: refusal", node: "build" }]);
  assert.deepEqual(row("Correction prompts"), [{ text: "Draft #2: 1", node: "draft" }]);
  assert.deepEqual(row("Rejects"), [{ text: "Review: reject, “It misses the empty-string case.”", node: "review" }]);
  assert.deepEqual(row("Time"), [{ text: "agents 192 ms, waiting on a person 513 ms", node: null }]);
});

test("a run with nothing wrong says so; tokens and cost show when steps reported them", () => {
  const clean: RunFactsJson = { ...finished, visits: [], failedAttempts: [], corrections: [], rejects: [], tokens: { input: 1200, output: 300, total: 1500, cost: { amount: 0.42, currency: "USD" } } };
  const card = scorecard(flow, { run: clean, source, recorded });
  assert.equal(card.summary, "Took 723 ms · no loops, failures, rejects or correction prompts · 1.5k tokens");
  assert.deepEqual(card.rows.find((r) => r.label === "Tokens")!.facts, [{ text: "1.2k in, 300 out, 0.42 USD", node: null }]);
  const noCost = scorecard(flow, { run: { ...clean, tokens: { ...clean.tokens!, cost: null } }, source, recorded });
  assert.match(noCost.rows.find((r) => r.label === "Tokens")!.facts[0].text, /cost not reported by every step$/);
});

test("a failed or cancelled run's ending names its step and why; a T3 run says once what T3 doesn't record", () => {
  const failed = scorecard(flow, { run: { ...finished, ending: { kind: "failed", status: "paused", step: "build", error: "timed out" } }, source, recorded });
  assert.deepEqual(failed.ending, { text: "Failed in Build (paused): timed out", node: "build", tone: "bad" });
  const cancelled = scorecard(flow, { run: { ...finished, ending: { kind: "cancelled", step: "review", reason: "not needed" } }, source, recorded });
  assert.deepEqual(cancelled.ending, { text: "Cancelled in Review: not needed", node: "review", tone: "neutral" });
  const t3 = scorecard(flow, { run: { ...finished, visits: [], failedAttempts: [], corrections: [], rejects: [] }, source: "t3", recorded: { journal: false, transcripts: false } });
  assert.equal(t3.summary, "Took 723 ms · no loops, failures or rejects");
  assert.match(t3.notRecorded!, /not recorded on T3\.$/);
  // A runner run whose folder couldn't be read isn't a T3 run.
  const unread = scorecard(flow, { run: finished, source, recorded: { journal: false, transcripts: false } });
  assert.match(unread.notRecorded!, /left out: this run's folder couldn't be read\.$/);
});
