// The subflow inspector's Inputs rows (#410).
import assert from "node:assert/strict";
import test from "node:test";
import type { Flow, SubflowNode } from "../src/model/flow.ts";
import { inputMapRows, inputsFor, withMapped } from "../web/src/subflow-inputs.ts";

const flow = (id: string, inputs: Flow["inputs"]): Flow => ({ format: "agentflows/v1", id, name: id, version: 1, inputs, start: [], nodes: [], edges: [] });
const node = (inputs?: Record<string, string>): SubflowNode => ({ id: "s", kind: "subflow", name: "Call", flow: "child", ...(inputs ? { inputs } : {}) });
const child = flow("child", [{ id: "ticket", required: true }, { id: "focus", required: true, default: "correctness" }, { id: "note" }, { id: "repo", required: true }]);
const parent = flow("parent", [{ id: "repo" }]);

test("a row per child input, saying what a blank field passes, then each mapped key the child doesn't declare", () => {
  const rows = inputMapRows(node({ ticket: "{{input.issue}}", tikcet: "x" }), child, parent);
  assert.deepEqual(
    rows.map((r) => [r.id, r.value, r.required, r.placeholder, r.unknown]),
    [
      ["ticket", "{{input.issue}}", true, "needs a value", false],
      ["focus", "", true, "default: correctness", false],
      ["note", "", false, "empty", false],
      ["repo", "", true, "{{input.repo}} by name", false],
      ["tikcet", "x", false, "", true],
    ],
  );
  assert.deepEqual(inputMapRows(node({ a: "1" }), undefined, parent).map((r) => [r.id, r.unknown]), [["a", false]], "a missing child is subflow_missing, so no key is called unknown");
  assert.deepEqual(inputMapRows(node(), undefined, parent), []);
});

test("setting a value maps it; clearing it drops the key, and the last one drops inputs", () => {
  assert.deepEqual(withMapped(undefined, "ticket", "{{input.issue}}"), { ticket: "{{input.issue}}" });
  assert.deepEqual(withMapped({ ticket: "a", note: "b" }, "note", ""), { ticket: "a" });
  assert.equal(withMapped({ ticket: "a" }, "ticket", undefined), undefined);
});

test("an input id named like an Object.prototype member reads only a mapped value", () => {
  const proto = flow("child", [{ id: "toString" }, { id: "constructor" }]);
  assert.deepEqual(inputMapRows(node(), proto, parent).map((r) => r.value), ["", ""]);
  assert.deepEqual(inputMapRows(node({ toString: "x" }), proto, parent).map((r) => r.value), ["x", ""]);
});

test("picking another flow keeps only the mapped keys the new child declares", () => {
  assert.deepEqual(inputsFor({ ticket: "a", gone: "b" }, child), { ticket: "a" });
  assert.equal(inputsFor({ gone: "b" }, child), undefined);
  assert.equal(inputsFor({ ticket: "a" }, undefined), undefined, "no flow picked: nothing to map");
  assert.equal(inputsFor(undefined, child), undefined);
});
