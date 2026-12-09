import assert from "node:assert/strict";
import test from "node:test";
import type { Node, NodeChange } from "@xyflow/react";
import { liveSizes, noneMeasured, recordSizes, withSizes, type Measured } from "../web/src/measured.ts";

const node = (id: string, exits?: string[]): Node => ({ id, position: { x: 0, y: 0 }, data: exits ? { exits: exits.map((x) => ({ id: x })) } : {} });
const dims = (id: string, width: number, height: number): NodeChange => ({ id, type: "dimensions", dimensions: { width, height } });
/** Render these nodes, then record what React Flow measured. */
const measure = (nodes: Node[], changes: NodeChange[], m: Measured = noneMeasured) => recordSizes(liveSizes(m, nodes), changes);

test("a node rebuilt from the flow keeps the size React Flow measured, so it is not measured again (#241)", () => {
  const nodes = [node("a"), node("b"), node("c")];
  const m = measure(nodes, [dims("a", 240, 112), dims("b", 130, 56)]);
  const [a, b, c] = withSizes(nodes, liveSizes(m, nodes).sizes);
  assert.deepEqual(a!.measured, { width: 240, height: 112 });
  assert.deepEqual(b!.measured, { width: 130, height: 56 });
  assert.equal(c!.measured, undefined, "a node not yet measured stays unmeasured");
});

test("a node that resizes takes its new size", () => {
  const nodes = [node("a")];
  const m = measure(nodes, [dims("a", 240, 129)], measure(nodes, [dims("a", 240, 112)]));
  assert.deepEqual(withSizes(nodes, m.sizes)[0]!.measured, { width: 240, height: 129 });
});

test("changes that carry no new size leave the sizes as they were, so nothing re-renders", () => {
  const m = measure([node("a")], [dims("a", 240, 112)]);
  const changes: NodeChange[] = [{ id: "a", type: "position", position: { x: 5, y: 5 } }, { id: "a", type: "select", selected: true }, dims("a", 240, 112)];
  assert.equal(recordSizes(m, changes), m);
});

test("a deleted node forgets its size", () => {
  const m = measure([node("a")], [dims("a", 240, 112)]);
  assert.equal(liveSizes(m, []).sizes.has("a"), false);
});

test("a renamed node's old id forgets its size, so a new block that takes that id is measured afresh", () => {
  const m = measure([node("agent-1"), node("b")], [dims("agent-1", 240, 112), dims("b", 130, 56)]);
  const renamed = liveSizes(m, [node("reviewer"), node("b")]);
  assert.equal(renamed.sizes.has("agent-1"), false);
  const readded = liveSizes(renamed, [node("reviewer"), node("b"), node("agent-1")]);
  assert.equal(withSizes([node("agent-1")], readded.sizes)[0]!.measured, undefined);
  assert.deepEqual(readded.sizes.get("b"), { width: 130, height: 56 });
});

test("a node whose handle ids change keeps no stale size, so React Flow measures its handles again", () => {
  const before = [node("agent-1", ["done", "failed"]), node("human-1", ["approved"])];
  const m = measure(before, [dims("agent-1", 240, 112), dims("human-1", 240, 129)]);
  for (const exits of [["ok", "failed"], ["failed", "done"]]) {
    const after = liveSizes(m, [node("agent-1", exits), before[1]!]);
    assert.equal(after.sizes.has("agent-1"), false, `exits ${exits.join(",")}`);
    assert.deepEqual(after.sizes.get("human-1"), { width: 240, height: 129 }, "an unchanged node keeps its size");
  }
});

test("when every node is still there with the same handles, the state stays the same object", () => {
  const m = liveSizes(measure([node("a", ["done"]), node("c")], [dims("a", 240, 112)]), [node("a", ["done"]), node("c")]);
  assert.equal(liveSizes(m, [node("a", ["done"]), node("c")]), m);
});

test("nodes that share an id settle after one render, so the canvas does not re-render forever (#257)", () => {
  const nodes = [node("a", ["done"]), node("a", ["ok", "failed"]), node("b")];
  const once = liveSizes(noneMeasured, nodes);
  assert.equal(liveSizes(once, nodes), once, "the second render keeps the same state");
  const m = recordSizes(once, [dims("a", 240, 112)]);
  assert.equal(liveSizes(m, nodes), m);
});
