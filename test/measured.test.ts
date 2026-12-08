import assert from "node:assert/strict";
import test from "node:test";
import type { Node, NodeChange } from "@xyflow/react";
import { liveSizes, recordSizes, withSizes, type Sizes } from "../web/src/measured.ts";

const node = (id: string): Node => ({ id, position: { x: 0, y: 0 }, data: {} });
const dims = (id: string, width: number, height: number): NodeChange => ({ id, type: "dimensions", dimensions: { width, height } });

test("a node rebuilt from the flow keeps the size React Flow measured, so it is not measured again (#241)", () => {
  const sizes = recordSizes(new Map(), [dims("a", 240, 112), dims("b", 130, 56)]);
  const [a, b, c] = withSizes([node("a"), node("b"), node("c")], sizes);
  assert.deepEqual(a!.measured, { width: 240, height: 112 });
  assert.deepEqual(b!.measured, { width: 130, height: 56 });
  assert.equal(c!.measured, undefined, "a node not yet measured stays unmeasured");
});

test("a node that resizes takes its new size", () => {
  const sizes = recordSizes(recordSizes(new Map(), [dims("a", 240, 112)]), [dims("a", 240, 129)]);
  assert.deepEqual(withSizes([node("a")], sizes)[0]!.measured, { width: 240, height: 129 });
});

test("changes that carry no new size leave the sizes as they were, so nothing re-renders", () => {
  const sizes: Sizes = recordSizes(new Map(), [dims("a", 240, 112)]);
  const changes: NodeChange[] = [{ id: "a", type: "position", position: { x: 5, y: 5 } }, { id: "a", type: "select", selected: true }, dims("a", 240, 112)];
  assert.equal(recordSizes(sizes, changes), sizes);
});

test("a removed node forgets its size", () => {
  const sizes = recordSizes(new Map(), [dims("a", 240, 112)]);
  assert.equal(recordSizes(sizes, [{ id: "a", type: "remove" }]).has("a"), false);
});

test("a renamed node's old id forgets its size, so a new block that takes that id is measured afresh", () => {
  const sizes = recordSizes(new Map(), [dims("agent-1", 240, 112), dims("b", 130, 56)]);
  const renamed = liveSizes(sizes, [node("reviewer"), node("b")]);
  assert.equal(renamed.has("agent-1"), false);
  assert.equal(withSizes([node("agent-1")], renamed)[0]!.measured, undefined);
  assert.deepEqual(renamed.get("b"), { width: 130, height: 56 });
});

test("when every size still has its node, the sizes stay the same map", () => {
  const sizes = recordSizes(new Map(), [dims("a", 240, 112)]);
  assert.equal(liveSizes(sizes, [node("a"), node("c")]), sizes);
});

test("the size logic loads without React, so node --test never reaches a UI runtime", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../web/src/measured.ts", import.meta.url), "utf8"));
  assert.doesNotMatch(source, /^import (?!type)[^;]*from "react"/m);
});
