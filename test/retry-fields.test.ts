import assert from "node:assert/strict";
import test from "node:test";
import { runnerOnly } from "../src/compiler/compile.ts";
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

test("the retries hint names the limit, and says runner only while a T3 compile refuses retries", () => {
  assert.match(retriesHint(false, MAX_RETRIES), new RegExp(`up to ${MAX_RETRIES}`));
  assert.doesNotMatch(retriesHint(false, MAX_RETRIES), /T3/);
  // When T3 runs retries, this compile check goes; drop the caveat from retriesHint with it.
  assert.deepEqual(runnerOnly(flowOf(agent({ retries: 1 }))).map((i) => i.code), ["t3_no_retries"]);
  assert.match(retriesHint(true, MAX_RETRIES), /runner only \(T3 can't install a flow that sets retries\)/);
});

test("the retry delay hint says runner only while a T3 compile refuses a delay-only step", () => {
  assert.doesNotMatch(retryDelayHint(false), /T3/);
  // When T3 runs retries, this compile check goes; drop the caveat from retryDelayHint with it.
  assert.deepEqual(runnerOnly(flowOf(agent({ retryDelay: "30 seconds" }))).map((i) => i.code), ["t3_no_retries"]);
  assert.match(retryDelayHint(true), /runner only \(T3 can't install a flow that sets a retry delay\)/);
});
