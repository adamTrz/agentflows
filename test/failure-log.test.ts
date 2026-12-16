import assert from "node:assert/strict";
import test from "node:test";
import type { RunStep, RunView } from "../src/model/run.ts";
import { cachedFailureLog, readFailureLog, type FailureLogText, type LogReads } from "../web/src/failure-log.ts";

const at = "2026-12-12T10:00:00.000Z";
const step = (over: Partial<RunStep>): RunStep => ({ name: "s", kind: "step", status: "failed", attempts: 1, detail: null, threadId: null, result: null, startedAt: at, endedAt: at, ...over });
const detail = { source: "runner", run: { runId: "r1" }, steps: [] } as unknown as RunView;
const reads = (over: Partial<LogReads>): LogReads => ({ run: () => Promise.reject(new Error("no run")), transcript: () => Promise.reject(new Error("no transcript")), ...over });

// #414: a throw while reading a child run's log left "Reading the log…" up for good.
test("a throw while reading a subflow's failing step resolves to an error note, not a read that never ends (#414)", async () => {
  const broken = reads({ run: async () => ({ source: "runner", steps: null }) as never });
  const log = await readFailureLog("child", detail, step({ name: "impl" }), "child-1", broken);
  assert.equal(log.text, "");
  assert.ok(log.error, JSON.stringify(log));
});

test("a failed log read for a finished step is read again on the next view, and a good one is kept (#414)", async () => {
  const key = `k-${Math.random()}`;
  let calls = 0;
  const answers: FailureLogText[] = [
    { text: "", from: null, note: null, error: { message: "The server did not answer." } },
    { text: "the log", from: "transcript", note: null },
  ];
  const read = () => Promise.resolve(answers[calls++]);
  assert.ok((await cachedFailureLog(key, true, read)).error, "the first read failed");
  assert.equal((await cachedFailureLog(key, true, read)).text, "the log", "the failure was not kept");
  assert.equal((await cachedFailureLog(key, true, read)).text, "the log", "the good read is kept");
  assert.equal(calls, 2);
});

test("a log read while the step still runs is not kept", async () => {
  const key = `k-${Math.random()}`;
  let calls = 0;
  const read = () => Promise.resolve({ text: `read ${++calls}`, from: null, note: null });
  await cachedFailureLog(key, false, read);
  assert.equal((await cachedFailureLog(key, false, read)).text, "read 2");
});
