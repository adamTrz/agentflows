import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import type { AgentBackend, OpenSession } from "../src/runner/agent.ts";
import { makeHost, openJournal, rebuild, runDefinition } from "../src/runner/host.ts";

type Turn = { stopReason: string; output?: unknown; reply?: string };
const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });
const done = { exit: "done", message: "ok" };
const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A backend whose n-th prompt runs turns[n] (the last repeats); it counts closes and records abort reasons. */
function fake(turns: ((signal: AbortSignal) => Promise<Turn>)[], extra: Partial<AgentBackend> = {}) {
  const seen = { closes: 0, reasons: [] as unknown[], opened: [] as OpenSession[] };
  let n = 0;
  const backend: AgentBackend = {
    id: "fake",
    cancelGrace: 100,
    open: async (o, signal) => {
      seen.opened.push(o);
      signal.addEventListener("abort", () => seen.reasons.push(signal.reason));
      return {
        id: "s1",
        prompt: (_text, s) => {
          s.addEventListener("abort", () => seen.reasons.push(s.reason));
          return turns[Math.min(n++, turns.length - 1)](s);
        },
        close: async () => void seen.closes++,
      };
    },
    ...extra,
  };
  return { backend, seen };
}

async function runAgent(backend: AgentBackend, options: Record<string, unknown> = {}, during?: (runsDir: string) => void) {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-seam-"));
  const host = makeHost([]);
  const def = {
    name: "one",
    options: { version: 1, payload: Schema.Unknown },
    body: () => host.agent("a", { project: runsDir, brief: "Do it.", returns: RETURNS, ...options }) as Effect.Effect<unknown, unknown>,
  };
  const running = Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend }));
  during?.(runsDir);
  const detail = await running;
  const file = join(runsDir, "r", "steps", "a.jsonl");
  const transcript = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  return { detail, step: detail.steps.find((s) => s.name === "a")!, transcript };
}

test("the session is closed once on success, a failed step, a timeout mid-prompt and a thrown prompt, and keeps its threadId", async () => {
  const cases: [string, ((s: AbortSignal) => Promise<Turn>)[], Record<string, unknown>][] = [
    ["completed", [async () => ({ stopReason: "end_turn", output: done })], {}],
    ["failed", [async () => ({ stopReason: "end_turn", output: { exit: "nope" } })], {}],
    ["failed", [never], { timeout: "200 millis" }],
    ["failed", [async () => Promise.reject(new Error("agent died"))], {}],
  ];
  for (const [status, turns, options] of cases) {
    const { backend, seen } = fake(turns);
    const { step } = await runAgent(backend, options);
    assert.equal(step.status, status, String(step.detail));
    assert.equal(seen.closes, 1, String(step.detail));
    assert.equal(step.threadId, "s1");
  }
});

test("only a turn that ended normally counts: a refusal with a valid result and max_tokens without one are cut short", async () => {
  for (const turn of [{ stopReason: "refusal", output: done }, { stopReason: "max_tokens" }]) {
    const { backend } = fake([async () => turn]);
    const { detail, step } = await runAgent(backend);
    assert.equal(detail.run.status, "paused");
    assert.match(String(step.detail), new RegExp(`the agent.s turn was cut short: ${turn.stopReason}`));
  }
});

test("the timeout covers correction prompts, and the backend's signal says timeout", async () => {
  const { backend, seen } = fake([async () => ({ stopReason: "end_turn" }), never]);
  const { step, transcript } = await runAgent(backend, { timeout: "300 millis" });
  assert.match(String(step.detail), /timed out after 300 millis/);
  assert.equal(transcript.filter((l) => l.kind === "prompt").length, 2);
  assert.deepEqual(seen.reasons, ["timeout"]);
});

test("a run cancel aborts the prompt with reason cancel", async () => {
  const { backend, seen } = fake([never]);
  const { detail } = await runAgent(backend, {}, (runsDir) => setTimeout(() => writeFileSync(join(runsDir, "r", "cancel.json"), JSON.stringify({ reason: "Stop." })), 300));
  assert.equal(detail.run.status, "cancelled");
  assert.deepEqual(seen.reasons, ["cancel"]);
  assert.equal(seen.closes, 1);
});

test("without returns the reply text is the result, as on T3, with no submit tool and no correction", async () => {
  const { backend, seen } = fake([async () => ({ stopReason: "end_turn", reply: "Just text." })]);
  const { step, transcript } = await runAgent(backend, { returns: undefined });
  assert.equal(step.status, "completed");
  assert.deepEqual(step.result, { value: "Just text.", thread: "s1" });
  assert.equal(seen.opened[0].outputSchema, undefined);
  assert.equal(transcript.filter((l) => l.kind === "prompt").length, 1);
});

test("the transcript keeps updates from opening on, then the session id, each prompt and the session's updates; a throwing update is dropped", async () => {
  const circular: { kind: string; self?: unknown } = { kind: "odd" };
  circular.self = circular;
  const { backend } = fake([async () => ({ stopReason: "end_turn", output: done })], {
    open: async (o) => {
      o.onUpdate({ kind: "replayed", text: "history" });
      return {
        id: "s1",
        prompt: async () => {
          o.onUpdate(circular);
          o.onUpdate({ kind: "submitted", output: done });
          return { stopReason: "end_turn", output: done };
        },
        close: async () => {},
      };
    },
  });
  const { step, transcript } = await runAgent(backend);
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(transcript.map((l) => l.kind), ["replayed", "session", "prompt", "submitted"]);
  assert.equal(transcript[1].sessionId, "s1");
  assert.equal(transcript[2].text, "Do it.");
});

test("a session that never opens times out with no threadId, and one that opens after the abort is closed", async () => {
  let closed = 0;
  let aborted: unknown;
  const late: AgentBackend = {
    id: "late",
    open: (_o, signal) => {
      signal.addEventListener("abort", () => (aborted = signal.reason));
      return wait(600).then(() => ({ id: "s1", prompt: never, close: async () => void closed++ }));
    },
  };
  const { step } = await runAgent(late, { timeout: "200 millis" });
  assert.match(String(step.detail), /timed out after 200 millis/);
  assert.equal(step.threadId, null);
  assert.equal(aborted, "timeout");
  await wait(600);
  assert.equal(closed, 1);
});

test("a close that never returns does not hold the step past the close limit", async () => {
  const { backend } = fake([never]);
  const stuck: AgentBackend = { id: "stuck", cancelGrace: 100, open: async (o, s) => ({ ...(await backend.open(o, s)), close: never }) };
  const started = Date.now();
  const { step, transcript } = await runAgent(stuck, { timeout: "200 millis" });
  assert.match(String(step.detail), /timed out after 200 millis/);
  assert.ok(Date.now() - started < 8000);
  assert.match(transcript.find((l) => l.kind === "close_failed").error, /close took over/);
});

test("a runner restart keeps the session id of an agent step it was running", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-seam-"));
  const { emit } = openJournal(dir);
  emit({ event: "run_started", run: { runId: "r", status: "running", startedAt: "x", endedAt: null } });
  emit({ event: "step_started", step: "a", kind: "agent" });
  emit({ event: "step_updated", step: "a", set: { threadId: "s1" } });
  emit({ event: "step_started", step: "b", kind: "agent" });
  emit({ event: "run_resumed" });
  const steps = rebuild(dir)!.steps;
  assert.deepEqual(steps.map((s) => [s.name, s.status, s.threadId]), [["a", "failed", "s1"]]);
});
