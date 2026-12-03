import assert from "node:assert/strict";
import test from "node:test";
import { isLaunchStep, nodeIdOfStep, type Flow } from "../src/model/flow.ts";
import { isActiveRun, isOpenRun, type RunStep, type RunView } from "../src/model/run.ts";
import { nodeRuns } from "../web/src/graph.ts";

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

test("an invoke's launch entry is not a visit of its subflow node", () => {
  assert.equal(isLaunchStep("implement/start"), true);
  assert.equal(isLaunchStep("implement@0/start"), true);
  assert.equal(isLaunchStep("implement"), false);
  assert.equal(isLaunchStep("review@1.0#2"), false);
  const flow = { nodes: [{ id: "implement", kind: "subflow", name: "Implement", flow: "implement-chain" }] } as Flow;
  const step = (name: string): RunStep => ({ name, kind: "step", status: "completed", attempts: 1, detail: null, threadId: null, result: null, startedAt: "", endedAt: "" });
  const detail = { steps: [step("implement/start"), step("implement")] } as RunView;
  assert.deepEqual(nodeRuns(flow, detail).get("implement")?.steps.map((s) => s.name), ["implement"]);
});

test("a permission question shows on its agent step's node, as waiting while open, and is not a visit", () => {
  assert.equal(isLaunchStep("fetch/permission-1"), false);
  assert.equal(isLaunchStep("fetch@0/permission-12"), false);
  assert.equal(isLaunchStep("fetch/start"), true);
  const flow = { nodes: [{ id: "fetch", kind: "agent", name: "Fetch" }] } as Flow;
  const step = (name: string, kind: RunStep["kind"], status: RunStep["status"]): RunStep => ({ name, kind, status, attempts: 1, detail: null, threadId: null, result: null, startedAt: "", endedAt: null });
  const at = (steps: RunStep[]) => nodeRuns(flow, { steps } as RunView).get("fetch")!;
  const open = at([step("fetch", "agent", "running"), step("fetch/permission-1", "ask", "running")]);
  assert.deepEqual([open.status, open.visits, open.steps.map((s) => s.name)], ["waiting", 1, ["fetch", "fetch/permission-1"]]);
  assert.equal(at([step("fetch", "agent", "running"), step("fetch/permission-1", "ask", "completed")]).status, "running", "answered: the agent runs on");
  assert.equal(at([step("fetch", "agent", "completed"), step("fetch/permission-1", "ask", "completed")]).status, "completed");
});
