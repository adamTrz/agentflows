import assert from "node:assert/strict";
import test from "node:test";
import type { AgentNode, Flow } from "../src/model/flow.ts";
import { validateFlow } from "../src/model/validate.ts";
import { retriesHint, retryDelayHint } from "../web/src/hostText.ts";
import { MAX_RETRIES, retriesPatch, retryDelayPatch } from "../web/src/retry-fields.ts";

const agent = (patch: Partial<AgentNode> = {}): AgentNode => ({ id: "think", kind: "agent", name: "Think", prompt: "p", exits: [{ id: "done", name: "Done" }], ...patch });
const flowOf = (node: AgentNode): Flow => ({
  format: "agentflows/v1",
  id: "solo",
  name: "Solo",
  version: 1,
  inputs: [],
  nodes: [node, { id: "end", kind: "end", name: "End" }],
  edges: [{ from: "think", exit: "done", to: "end" }],
  start: ["think"],
});

test("the retries field keeps a typed count inside validation's limits, so saving never refuses it", () => {
  for (const typed of ["0", "1", "3", "10", "11", "999", "2.7", "-4", "", " ", "abc"]) {
    const node = agent(retriesPatch(typed));
    assert.deepEqual(validateFlow(flowOf(node)), [], `typed ${JSON.stringify(typed)}`);
  }
  assert.deepEqual(retriesPatch("3"), { retries: 3 });
  assert.deepEqual(retriesPatch(String(MAX_RETRIES + 5)), { retries: MAX_RETRIES });
  assert.deepEqual(retriesPatch("2.7"), { retries: 2 });
  assert.deepEqual(retriesPatch("0"), { retries: undefined });
  assert.deepEqual(retriesPatch(""), { retries: undefined });
  assert.deepEqual(retriesPatch("-4"), { retries: undefined });
  // The limit is validation's own: one more than it fails there.
  assert.deepEqual(validateFlow(flowOf(agent({ retries: MAX_RETRIES + 1 }))).map((i) => i.code), ["invalid_retries"]);
});

test("the retry delay field writes the typed duration, which validation checks, and clears when empty", () => {
  assert.deepEqual(retryDelayPatch(" 30 seconds "), { retryDelay: "30 seconds" });
  assert.deepEqual(retryDelayPatch(""), { retryDelay: undefined });
  assert.deepEqual(validateFlow(flowOf(agent({ retries: 2, ...retryDelayPatch("30 seconds") }))), []);
  assert.deepEqual(validateFlow(flowOf(agent(retryDelayPatch("soon")))).map((i) => i.code), ["invalid_duration"]);
});

test("the retries and retry delay hints name no engine: T3 and the Flows runner both run them (#210)", () => {
  assert.match(retriesHint(MAX_RETRIES), new RegExp(`up to ${MAX_RETRIES}`));
  assert.doesNotMatch(retriesHint(MAX_RETRIES), /T3|runner/);
  assert.doesNotMatch(retryDelayHint(), /T3|runner/);
});
