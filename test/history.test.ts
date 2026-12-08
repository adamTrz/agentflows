import assert from "node:assert/strict";
import test from "node:test";
import type { Flow, FlowNode } from "../src/model/flow.ts";
import { canRedo, canUndo, COALESCE_MS, editKey, historyShortcut, record, redo, replace, start, undo, type KeyLike } from "../web/src/history.ts";

const node = (id: string, x = 0): FlowNode => ({ id, kind: "command", name: id, command: "echo hi", position: { x, y: 0 } }) as unknown as FlowNode;
const flow = (): Flow =>
  ({
    format: "agentflows/v1",
    id: "f",
    name: "F",
    version: 1,
    inputs: [],
    start: ["a"],
    nodes: [node("a"), node("b")],
    edges: [{ from: "a", exit: "done", to: "b" }],
  }) as unknown as Flow;

// Records an edit the way the editor does: keyed by what changed.
const edit = (h: ReturnType<typeof start<Flow>>, next: Flow, at: number) => record(h, next, { key: editKey(h.present, next), at });

test("record pushes the present onto the past; undo and redo walk it back and forth", () => {
  let h = start(1);
  h = record(h, 2, { at: 0 });
  h = record(h, 3, { at: 10_000 });
  assert.deepEqual(h.past, [1, 2]);
  assert.equal(h.present, 3);
  h = undo(h);
  assert.equal(h.present, 2);
  assert.ok(canRedo(h));
  h = undo(h);
  assert.equal(h.present, 1);
  assert.ok(!canUndo(h));
  assert.equal(undo(h), h, "undo with nothing to undo is a no-op");
  h = redo(redo(h));
  assert.equal(h.present, 3);
  assert.equal(redo(h), h, "redo with nothing to redo is a no-op");
});

test("a new edit after an undo clears the redo stack", () => {
  let h = record(record(start(1), 2, { at: 0 }), 3, { at: 5000 });
  h = undo(h);
  h = record(h, 4, { at: 10_000 });
  assert.ok(!canRedo(h));
  assert.deepEqual(h.past, [1, 2]);
  assert.equal(h.present, 4);
});

test("the past is capped, dropping the oldest steps", () => {
  let h = start(0);
  for (let i = 1; i <= 10; i++) h = record(h, i, { at: i * 5000, cap: 3 });
  assert.deepEqual(h.past, [7, 8, 9]);
});

test("recording the same value is not a step", () => {
  const h = start(1);
  assert.equal(record(h, 1, { at: 0 }), h);
});

test("edits with the same key close together are one step; a gap or another key splits them", () => {
  let h = start("");
  h = record(h, "a", { key: "k", at: 0 });
  h = record(h, "ab", { key: "k", at: 300 });
  h = record(h, "abc", { key: "k", at: 300 + COALESCE_MS - 1 });
  assert.deepEqual(h.past, [""]);
  h = record(h, "abcd", { key: "k", at: 600 + 2 * COALESCE_MS });
  assert.deepEqual(h.past, ["", "abc"]);
  h = record(h, "abcde", { key: "other", at: 600 + 2 * COALESCE_MS + 1 });
  assert.deepEqual(h.past, ["", "abc", "abcd"]);
  h = record(h, "x", { at: 600 + 2 * COALESCE_MS + 2 });
  h = record(h, "y", { at: 600 + 2 * COALESCE_MS + 3 });
  assert.equal(h.past.length, 5, "keyless edits never merge");
});

test("an undo ends the coalescing run, so the next edit is its own step", () => {
  let h = record(record(start(""), "a", { key: "k", at: 0 }), "ab", { key: "k", at: 5000 });
  h = undo(h);
  h = record(h, "aX", { key: "k", at: 5100 });
  assert.deepEqual(h.past, ["", "a"]);
});

test("replace swaps the present without a step and ends the coalescing run", () => {
  let h = record(start(1), 2, { key: "k", at: 0 });
  h = replace(h, 3);
  assert.deepEqual(h.past, [1]);
  assert.equal(h.present, 3);
  h = record(h, 4, { key: "k", at: 10 });
  assert.deepEqual(h.past, [1, 3]);
});

test("a canvas drag is one undo step that puts the node back", () => {
  const f0 = flow();
  let h = start(f0);
  let f = f0;
  for (let x = 1; x <= 20; x++) {
    f = { ...f, nodes: f.nodes.map((n) => (n.id === "a" ? { ...n, position: { x, y: 0 } } : n)) };
    h = edit(h, f, x * 16);
  }
  assert.equal(h.past.length, 1);
  assert.equal(undo(h).present, f0);
});

test("typing in one inspector field is one step; moving to another field starts a new one", () => {
  const f0 = flow();
  let h = start(f0);
  const patch = (f: Flow, p: Partial<FlowNode>) => ({ ...f, nodes: f.nodes.map((n) => (n.id === "b" ? ({ ...n, ...p } as FlowNode) : n)) });
  let f = f0;
  for (const name of ["B", "Bu", "Bui", "Buil", "Build"]) h = edit(h, (f = patch(f, { name })), 100);
  assert.equal(h.past.length, 1);
  h = edit(h, (f = patch(f, { command: "npm test" } as Partial<FlowNode>)), 200);
  assert.equal(h.past.length, 2);
  h = edit(h, (f = { ...f, name: "Flow" }), 300);
  h = edit(h, (f = { ...f, name: "Flow 2" }), 400);
  assert.equal(h.past.length, 3, "flow-level field edits coalesce among themselves");
});

test("deleting a node and undoing brings back the node, its edges and its settings", () => {
  const f0 = flow();
  const deleted = { ...f0, nodes: f0.nodes.filter((n) => n.id !== "a"), edges: [], start: [] };
  assert.equal(editKey(f0, deleted), undefined);
  const h = undo(edit(start(f0), deleted, 0));
  assert.deepEqual(h.present, f0);
  assert.deepEqual(redo(h).present, deleted);
});

test("wiring, unwiring and adding nodes are never merged", () => {
  const f0 = flow();
  assert.equal(editKey(f0, { ...f0, edges: [] }), undefined);
  assert.equal(editKey(f0, { ...f0, start: [] }), undefined);
  assert.equal(editKey(f0, { ...f0, nodes: [...f0.nodes, node("c")] }), undefined);
  const renamed = { ...f0, nodes: f0.nodes.map((n) => (n.id === "a" ? { ...n, id: "z" } : n)) };
  assert.equal(editKey(f0, renamed), undefined);
});

const key = (k: Partial<KeyLike>): KeyLike => ({ key: "z", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: { tagName: "DIV" }, ...k });

test("Cmd/Ctrl+Z undoes, with Shift it redoes, Ctrl+Y redoes", () => {
  assert.equal(historyShortcut(key({ metaKey: true })), "undo");
  assert.equal(historyShortcut(key({ ctrlKey: true })), "undo");
  assert.equal(historyShortcut(key({ metaKey: true, shiftKey: true, key: "Z" })), "redo");
  assert.equal(historyShortcut(key({ ctrlKey: true, shiftKey: true, key: "Z" })), "redo");
  assert.equal(historyShortcut(key({ ctrlKey: true, key: "y" })), "redo");
  assert.equal(historyShortcut(key({})), null);
  assert.equal(historyShortcut(key({ metaKey: true, altKey: true })), null);
  assert.equal(historyShortcut(key({ metaKey: true, key: "s" })), null);
});

test("shortcuts don't fire while typing in a text field", () => {
  for (const target of [{ tagName: "INPUT" }, { tagName: "INPUT", type: "text" }, { tagName: "input", type: "search" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }])
    assert.equal(historyShortcut(key({ metaKey: true, target })), null, JSON.stringify(target));
  assert.equal(historyShortcut(key({ metaKey: true, target: { tagName: "INPUT", type: "checkbox" } })), "undo");
  assert.equal(historyShortcut(key({ metaKey: true, target: { tagName: "BUTTON" } })), "undo");
  assert.equal(historyShortcut(key({ metaKey: true, target: null })), "undo");
});

test("an edit that moves the start and the nodes together (Auto-arrange) never merges with a drag", () => {
  const f0 = flow();
  const dragged = { ...f0, startPosition: { x: 5, y: 5 } };
  assert.equal(editKey(f0, dragged), "move:start");
  const arranged = { ...dragged, startPosition: { x: 0, y: 0 }, nodes: dragged.nodes.map((n) => ({ ...n, position: { x: 9, y: 9 } })) };
  assert.equal(editKey(dragged, arranged), undefined);
  const h = edit(edit(start(f0), dragged, 0), arranged, 100);
  assert.equal(h.past.length, 2);
});

test("checkbox flips are their own steps, so flipping twice doesn't fold into a no-op", () => {
  const f0 = flow();
  const on = { ...f0, nodes: f0.nodes.map((n) => (n.id === "a" ? ({ ...n, continueThread: true } as unknown as FlowNode) : n)) };
  const off = { ...on, nodes: on.nodes.map((n) => (n.id === "a" ? ({ ...n, continueThread: false } as unknown as FlowNode) : n)) };
  assert.equal(editKey(f0, on), undefined);
  const h = edit(edit(start(f0), on, 0), off, 100);
  assert.equal(h.past.length, 2);
  assert.equal(undo(h).present, on);
});

test("checkbox flips nested in an object or an array are their own steps too", () => {
  const f0 = flow();
  const ws = (startFromOrigin?: boolean) => ({ type: "worktree", baseRef: "main", ...(startFromOrigin ? { startFromOrigin } : {}) });
  const withWs = (f: Flow, w: object) => ({ ...f, nodes: f.nodes.map((n) => (n.id === "a" ? ({ ...n, workspace: w } as unknown as FlowNode) : n)) });
  const base = withWs(f0, ws());
  const on = withWs(base, ws(true));
  const off = withWs(on, ws());
  assert.equal(editKey(base, on), undefined, "startFromOrigin on");
  assert.equal(editKey(on, off), undefined, "startFromOrigin off, field dropped");
  assert.equal(edit(edit(start(base), on, 0), off, 100).past.length, 2);

  const withInputs = (inputs: object[]) => ({ ...f0, inputs }) as unknown as Flow;
  const i0 = withInputs([{ id: "x", name: "X", required: false }]);
  const i1 = withInputs([{ id: "x", name: "X", required: true }]);
  assert.equal(editKey(i0, i1), undefined, "required on a flow input");
  assert.equal(editKey(i0, withInputs([{ id: "x", name: "XY", required: false }])), "flow:inputs", "typing in an input still merges");
});
