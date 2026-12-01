import assert from "node:assert/strict";
import test from "node:test";
import { nodeIdOfStep } from "../src/model/flow.ts";
import { isActiveRun, isOpenRun } from "../src/model/run.ts";

test("a step name maps back to the node it ran", () => {
  assert.equal(nodeIdOfStep("digest"), "digest");
  assert.equal(nodeIdOfStep("review@1.0#2"), "review");
  assert.equal(nodeIdOfStep("fix#3"), "fix");
  // T3 journals an invoke's launch as "<step>/start"; it belongs to the subflow node.
  assert.equal(nodeIdOfStep("implement/start"), "implement");
  assert.equal(nodeIdOfStep("implement@0/start"), "implement");
});

test("run statuses group into active (moving or waiting on someone) and open (not ended)", () => {
  const all = ["running", "waiting", "paused", "completed", "stopped", "cancelled", "failed"];
  assert.deepEqual(all.filter(isActiveRun), ["running", "waiting"]);
  assert.deepEqual(all.filter(isOpenRun), ["running", "waiting", "paused"]);
});
