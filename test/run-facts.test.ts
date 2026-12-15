import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { RunDetail } from "../src/model/run.ts";
import { readRunFacts, runFacts, type JournalEvent } from "../src/runs/run-facts.ts";

// Sim runs recorded by test/fixtures/run-facts/record.ts.
const runs = join(new URL(".", import.meta.url).pathname, "fixtures", "run-facts", "runs");
const facts = (id: string) => readRunFacts(join(runs, id))!;
const detailOf = (id: string): RunDetail => JSON.parse(readFileSync(join(runs, id, "run.json"), "utf8"));
const spent = (detail: RunDetail, name: string) => {
  const s = detail.steps.find((x) => x.name === name)!;
  return Date.parse(s.endedAt!) - Date.parse(s.startedAt);
};

test("a finished run's facts: its ending, loop visits, the reject with its reason, a correction prompt and a failed attempt retried", () => {
  const f = facts("finished");
  assert.equal(f.status, "completed");
  assert.deepEqual(f.ending, { kind: "end", node: "shipped", message: "Built." });
  assert.deepEqual(f.visits, [
    { node: "draft", count: 2, steps: ["draft", "draft#2"] },
    { node: "review", count: 2, steps: ["review", "review#2"] },
    { node: "build", count: 1, steps: ["build"] },
    { node: "shipped", count: 1, steps: ["shipped"] },
  ]);
  assert.deepEqual(f.rejects, [{ step: "review", choice: "reject", reason: "It misses the empty-string case." }]);
  assert.deepEqual(f.corrections, [{ step: "draft#2", count: 1 }]);
  assert.deepEqual(f.failedAttempts, [{ step: "build", attempt: 1, error: "the agent's turn was cut short: refusal" }]);
  const build = f.steps.find((s) => s.step === "build")!;
  assert.deepEqual({ attempts: build.attempts, status: build.status, exit: build.exit }, { attempts: 2, status: "completed", exit: "done" });
  // Sim agents report no tokens and no model.
  assert.equal(f.tokens, null);
  assert.deepEqual(f.models, []);
});

test("a finished run's time: the person's on its Human steps, the agents' on its agent steps, every attempt counted", () => {
  const f = facts("finished");
  const d = detailOf("finished");
  assert.equal(f.time.personMs, spent(d, "review") + spent(d, "review#2"));
  assert.equal(f.time.agentMs, spent(d, "draft") + spent(d, "draft#2") + spent(d, "build") + spent(d, "build/attempt-2"));
  assert.equal(f.time.queuedMs, 0);
  assert.equal(f.durationMs, Date.parse(d.run.endedAt!) - Date.parse(d.run.startedAt));
  assert.deepEqual(
    f.steps.map((s) => [s.step, s.node, s.visit, s.kind]),
    [["draft", "draft", 1, "agent"], ["review", "review", 1, "ask"], ["draft#2", "draft", 2, "agent"], ["review#2", "review", 2, "ask"], ["build", "build", 1, "agent"], ["shipped", "shipped", 1, "step"]],
  );
});

test("a cancelled run ends cancelled in the step it was waiting in, which doesn't count as a failed attempt", () => {
  const f = facts("cancelled");
  assert.deepEqual(f.ending, { kind: "cancelled", step: "review", reason: "cancelled from the terminal" });
  assert.deepEqual(f.failedAttempts, []);
  assert.deepEqual(f.rejects, []);
  // The question was open until the cancel: the person's time runs to it.
  assert.equal(f.time.personMs, spent(detailOf("cancelled"), "review"));
});

test("a run that failed ends failed in the step whose every attempt failed, with the error", () => {
  const f = facts("failed");
  assert.deepEqual(f.ending, { kind: "failed", status: "paused", step: "build", error: "timed out after 30 minutes" });
  assert.deepEqual(f.failedAttempts, [
    { step: "build", attempt: 1, error: "timed out after 30 minutes" },
    { step: "build/attempt-2", attempt: 2, error: "timed out after 30 minutes" },
  ]);
  assert.equal(f.steps.find((s) => s.step === "build")?.status, "failed");
});

test("what a real-agent run adds: tokens and the model per attempt, queue time, and permission questions with who answered", () => {
  // The finished sim run, with what the runner journals for real agents put on its build step.
  const d = detailOf("finished");
  const step = (name: string) => d.steps.find((s) => s.name === name)!;
  const at = (name: string, plus: number) => new Date(Date.parse(step(name).startedAt) + plus).toISOString();
  step("build").usage = { inputTokens: 100, outputTokens: 10, totalTokens: 1100, cost: { amount: 0.5, currency: "USD" } };
  step("build/attempt-2").usage = { inputTokens: 200, outputTokens: 20, totalTokens: 2200, cost: { amount: 1, currency: "USD" } };
  step("build/attempt-2").ran = { agent: "claude", requested: "opus", via: "model", reported: "claude-opus-5-5", substitution: { from: "opus", to: "sonnet" } };
  const question = { ...step("build/attempt-2"), name: "build/attempt-2/permission-1", kind: "ask" as const, startedAt: at("build/attempt-2", 5), endedAt: at("build/attempt-2", 25), request: { title: "Run rm -rf build" }, result: { choice: "deny" }, usage: undefined, ran: undefined };
  d.steps.push(question);
  const transcripts = {
    "build/attempt-2": [
      { kind: "session", sessionId: "s1" },
      { kind: "prompt", text: "Build it." },
      { kind: "permission_answered", title: "Read src", allowed: true, by: "auto" },
      // A runner restart resumes the session; its first prompt is the resume prompt, not a correction.
      { kind: "session", sessionId: "s1", resumed: true },
      { kind: "prompt", text: "Your session was interrupted" },
    ].map((l) => JSON.stringify(l)).join("\n"),
  };
  const journal: JournalEvent[] = [
    { at: at("build", 0), event: "step_queued", step: "build", set: { detail: "Queued" } },
    { at: at("build", 12), event: "step_updated", step: "build", set: { detail: "Build it." } },
  ];
  const f = runFacts(d, transcripts, journal);
  const build = f.steps.find((s) => s.step === "build")!;
  assert.deepEqual(build.tokens, { input: 300, output: 30, total: 3300, cost: { amount: 1.5, currency: "USD" } });
  assert.deepEqual(f.tokens, build.tokens);
  assert.deepEqual(f.models, [{ step: "build/attempt-2", agent: "claude", requested: "opus", reported: "claude-opus-5-5", substitution: { from: "opus", to: "sonnet" } }]);
  assert.equal(build.queuedMs, 12);
  assert.equal(build.personMs, 20);
  assert.equal(build.workMs, spent(d, "build") + spent(d, "build/attempt-2") - 12 - 20);
  assert.equal(build.corrections, 0);
  assert.deepEqual(build.permissions, [
    { step: "build/attempt-2/permission-1", title: "Run rm -rf build", allowed: false, by: "person", waitedMs: 20 },
    { step: "build/attempt-2", title: "Read src", allowed: true, by: "auto", waitedMs: null },
  ]);
  assert.deepEqual(f.rejects.at(-1), { step: "build/attempt-2/permission-1", choice: "deny", reason: null });
  assert.equal(f.steps.some((s) => s.step.includes("permission")), false, "a permission question belongs to its step, not a visit of its own");
});

test("a run's cost is left out when one step reported none, rather than shown short", () => {
  const d = detailOf("finished");
  d.steps.find((s) => s.name === "draft")!.usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2, cost: { amount: 1, currency: "USD" } };
  d.steps.find((s) => s.name === "draft#2")!.usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  assert.deepEqual(runFacts(d).tokens, { input: 2, output: 2, total: 4, cost: null });
});

test("an open run's ending is open, and its running step's time runs to the run's last update", () => {
  const d = detailOf("cancelled");
  const review = d.steps.find((s) => s.name === "review")!;
  Object.assign(review, { status: "running", detail: null, endedAt: null });
  Object.assign(d.run, { status: "waiting", detail: "question review", endedAt: null });
  const f = runFacts(d);
  assert.deepEqual(f.ending, { kind: "open", status: "waiting" });
  assert.equal(f.steps.find((s) => s.step === "review")?.personMs, Date.parse(d.run.updatedAt) - Date.parse(review.startedAt));
});
