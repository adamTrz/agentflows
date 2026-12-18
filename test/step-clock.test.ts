// The step's clock (src/runner/agent.ts) on mocked timers, so how much of the limit it keeps across a permission
// question is checked exactly, not against a busy machine's wall clock (#531). test/acp.test.ts checks the wiring:
// that a real step pauses on its question and times out after the answer.
import assert from "node:assert/strict";
import test from "node:test";
import { stepClock } from "../src/runner/agent.ts";

test("a paused clock keeps the time used before the pause and fires after only what is left once resumed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let firedAt: number | undefined;
  const clock = stepClock(3000, () => (firedAt = Date.now()));
  t.mock.timers.tick(1000);
  clock.pause();
  // Waiting on the question far longer than the whole limit does not run the clock out.
  t.mock.timers.tick(10_000);
  assert.equal(firedAt, undefined, "fired while paused");
  clock.resume();
  t.mock.timers.tick(1999);
  assert.equal(firedAt, undefined, "fired before the 2000 ms left after the pause");
  t.mock.timers.tick(1);
  assert.equal(firedAt, 13_000, "the 1000 ms used before the question count toward the limit");
});

test("pauses nest: the clock runs again only when the last open question ends, and fires once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const fired: number[] = [];
  const clock = stepClock(3000, () => fired.push(Date.now()));
  t.mock.timers.tick(500);
  clock.pause();
  t.mock.timers.tick(500);
  clock.pause();
  t.mock.timers.tick(4000);
  clock.resume();
  t.mock.timers.tick(4000);
  assert.deepEqual(fired, [], "one question still open");
  clock.resume();
  t.mock.timers.tick(2500);
  assert.deepEqual(fired, [11_500]);
  clock.pause();
  clock.resume();
  t.mock.timers.tick(10_000);
  assert.deepEqual(fired, [11_500], "a fired clock stays fired");
});

test("a stopped clock never fires", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let fired = false;
  const clock = stepClock(1000, () => (fired = true));
  t.mock.timers.tick(500);
  clock.stop();
  t.mock.timers.tick(5000);
  assert.equal(fired, false);
});
