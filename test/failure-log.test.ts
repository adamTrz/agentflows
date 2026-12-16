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

test("a throw while reading an agent's transcript, or a failed fetch of it, resolves to an error note too (#414)", async () => {
  const s = step({ name: "fix", kind: "agent" });
  const thrown = await readFailureLog("transcript", detail, s, null, reads({ transcript: async () => ({ lines: null }) as never }));
  assert.ok(thrown.error, JSON.stringify(thrown));
  const rejected = await readFailureLog("transcript", detail, s, null, reads({}));
  assert.ok(rejected.error, JSON.stringify(rejected));
  const sync = await readFailureLog("transcript", detail, s, null, reads({ transcript: () => { throw new Error("boom"); } }));
  assert.ok(sync.error, JSON.stringify(sync));
});

test("a read that rejects or throws resolves to an error note, is not kept, and is read again on the next view (#414)", async () => {
  const key = `k-${Math.random()}`;
  let calls = 0;
  const read = (): Promise<FailureLogText> => {
    calls++;
    if (calls === 1) return Promise.reject(new Error("dropped"));
    if (calls === 2) throw new Error("thrown");
    return Promise.resolve({ text: "the log", from: null, note: null });
  };
  assert.ok((await cachedFailureLog(key, true, read)).error, "a rejected read");
  assert.ok((await cachedFailureLog(key, true, read)).error, "a thrown read");
  assert.equal((await cachedFailureLog(key, true, read)).text, "the log");
  assert.equal((await cachedFailureLog(key, true, read)).text, "the log", "kept once it worked");
  assert.equal(calls, 3);
});

test("a failed read while the step still runs is read again too", async () => {
  const key = `k-${Math.random()}`;
  let calls = 0;
  const read = () => Promise.resolve<FailureLogText>(++calls === 1 ? { text: "", from: null, note: null, error: { message: "no" } } : { text: "ok", from: null, note: null });
  assert.ok((await cachedFailureLog(key, false, read)).error);
  assert.equal((await cachedFailureLog(key, false, read)).text, "ok");
});
