import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { checkReadiness, validateFlow } from "../src/model/validate.ts";
import { simulate } from "../src/sim/run.ts";

const base = (over: Partial<Flow>): Flow => ({
  format: "agentflows/v1",
  id: "t",
  name: "t",
  version: 1,
  inputs: [],
  project: "/tmp",
  start: ["a"],
  nodes: [],
  edges: [],
  ...over,
});
const agent = (id: string, exits = ["done"]) => ({ id, kind: "agent" as const, name: id, prompt: "p", exits: exits.map((x) => ({ id: x, name: x })) });
const codes = (flow: Flow, lib = new Map<string, Flow>()) => checkReadiness(flow, lib).map((i) => i.code).sort();

test("structural validation rejects malformed documents", () => {
  assert.deepEqual(validateFlow({}).map((i) => i.code).slice(0, 2), ["format", "invalid_id"]);
  const bad = base({ nodes: [agent("a"), agent("a")], edges: [{ from: "a", exit: "done", to: "zz" }] });
  assert.deepEqual(validateFlow(bad).map((i) => i.code).sort(), ["duplicate_node_id", "unknown_edge_target"]);
});

test("readiness catches unbounded loops, lonely joins, unknown exits and unreachable nodes", () => {
  const flow = base({
    nodes: [agent("a"), agent("b"), { id: "j", kind: "join", name: "j" }, { id: "e", kind: "end", name: "e" }, agent("orphan")],
    edges: [
      { from: "a", exit: "done", to: "b" },
      { from: "b", exit: "done", to: "a" },
      { from: "b", exit: "nope", to: "j" },
      { from: "j", exit: "output", to: "e" },
    ],
  });
  assert.deepEqual(codes(flow), ["join_sources_required", "unbounded_loop", "unknown_exit", "unreachable"]);
});

test("a loop through a condition or a human step is allowed", () => {
  const flow = base({
    nodes: [agent("a", ["again", "ok"]), { id: "c", kind: "condition", name: "c", rules: [{ exit: "stop", name: "s", fromVisit: 3 }] }, { id: "e", kind: "end", name: "e" }],
    edges: [
      { from: "a", exit: "again", to: "c" },
      { from: "c", exit: "otherwise", to: "a" },
      { from: "c", exit: "stop", to: "e" },
      { from: "a", exit: "ok", to: "e" },
    ],
  });
  assert.deepEqual(codes(flow), []);
});

test("subflow cycles are refused", () => {
  const a = base({ id: "fa", start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "s", flow: "fb" }], edges: [] });
  const b = base({ id: "fb", start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "s", flow: "fa" }, { id: "e", kind: "end", name: "e" }], edges: [] });
  const lib = new Map([["fa", a], ["fb", b]]);
  assert.ok(codes(a, lib).includes("subflow_cycle"));
});

test("nested parallel branches join in the right place and every step name is unique", async () => {
  // a fans out to b and c; c fans out again to d and e; d and e join, then that join and b join.
  const flow = base({
    id: "nested",
    nodes: [
      agent("a"), agent("b"), agent("c"), agent("d"), agent("e"),
      { id: "inner", kind: "join", name: "inner" }, agent("after-inner"),
      { id: "outer", kind: "join", name: "outer" }, { id: "end", kind: "end", name: "end" },
    ],
    edges: [
      { from: "a", exit: "done", to: "b" }, { from: "a", exit: "done", to: "c" },
      { from: "c", exit: "done", to: "d" }, { from: "c", exit: "done", to: "e" },
      { from: "d", exit: "done", to: "inner" }, { from: "e", exit: "done", to: "inner" },
      { from: "inner", exit: "output", to: "after-inner" },
      { from: "after-inner", exit: "done", to: "outer" }, { from: "b", exit: "done", to: "outer" },
      { from: "outer", exit: "output", to: "end" },
    ],
  });
  const lib = new Map([["nested", flow]]);
  assert.deepEqual(codes(flow, lib), []);
  const answer = (id: string, delayMs: number) => [{ exit: "done", message: `from ${id}`, delayMs }];
  const script = { agents: Object.fromEntries(["a", "b", "c", "d", "e", "after-inner"].map((id, i) => [id, answer(id, 5 + ((i * 7) % 20))])) };
  const detail = await simulate("nested", lib, {}, script, mkdtempSync(join(tmpdir(), "t3f-")), "n1");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...names].sort(), ["a", "after-inner@1", "b@0", "c@1", "d@1.0", "e@1.1", "end", "inner@1", "outer"].sort());
  const outer = detail.steps.find((s) => s.name === "outer")!.result as string;
  assert.equal(outer, "## From after-inner\n\nfrom after-inner\n\n## From b\n\nfrom b");
});
