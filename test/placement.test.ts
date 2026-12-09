import assert from "node:assert/strict";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { textLinesOf, toReactFlow, type FlowNodeData } from "../web/src/graph.ts";
import { autoLayout } from "../web/src/layout.ts";
import { blockHeight, canvasCentre, EXIT_DOT_OVERHANG, freeSpot, NEW_BLOCK, START_NODE, type Rect } from "../web/src/placement.ts";

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const block = (p: { x: number; y: number }): Rect => ({ ...p, ...NEW_BLOCK });

test("a block dropped on an empty spot stays where it was dropped", () => {
  assert.deepEqual(freeSpot({ x: 400, y: 300 }, [{ x: 0, y: 0, ...START_NODE }]), { x: 400, y: 300 });
});

test("a block dropped on the Flow input moves to the nearest spot clear of it and its exit dot", () => {
  const start: Rect = { x: -200, y: 0, ...START_NODE };
  const spot = freeSpot({ x: -200, y: 0 }, [start]);
  assert.notDeepEqual(spot, { x: -200, y: 0 });
  const withDot = { ...start, width: start.width + EXIT_DOT_OVERHANG };
  assert.ok(!overlap(block(spot), withDot), `block at ${JSON.stringify(spot)} covers the Flow input or its dot`);
  assert.ok(Math.hypot(spot.x + 200, spot.y) < 300, "it stays near where it was dropped");
});

test("a block placed among several nodes clears every one of them", () => {
  const taken: Rect[] = [
    { x: 0, y: 0, ...START_NODE },
    { x: 200, y: 0, width: 240, height: 112 },
    { x: 200, y: 140, width: 240, height: 112 },
  ];
  const spot = freeSpot({ x: 210, y: 60 }, taken);
  for (const r of taken) assert.ok(!overlap(block(spot), { ...r, width: r.width + EXIT_DOT_OVERHANG }));
});

test("a block dropped at the canvas edge moves inside the visible canvas", () => {
  const visible: Rect = { x: 0, y: 0, width: 700, height: 700 };
  const spot = freeSpot({ x: -40, y: 300 }, [], NEW_BLOCK, visible);
  assert.deepEqual(spot, { x: 0, y: 300 });
  const crowded = freeSpot({ x: 0, y: 0 }, [{ x: 0, y: 0, ...START_NODE }], NEW_BLOCK, visible);
  assert.ok(crowded.x >= 0 && crowded.y >= 0 && crowded.x + NEW_BLOCK.width + EXIT_DOT_OVERHANG <= 700 && crowded.y + NEW_BLOCK.height <= 700);
});

test("the double-click spot centres the block in the canvas, not the window", () => {
  const canvas = { x: 210, y: 89, width: 730, height: 711 };
  const p = canvasCentre(canvas, NEW_BLOCK, 1);
  assert.equal(p.x + NEW_BLOCK.width / 2, canvas.x + canvas.width / 2);
  assert.equal(p.y + NEW_BLOCK.height / 2, canvas.y + canvas.height / 2);
  const zoomed = canvasCentre(canvas, NEW_BLOCK, 0.5);
  assert.equal(zoomed.x + (NEW_BLOCK.width * 0.5) / 2, canvas.x + canvas.width / 2);
});

test("Auto-arrange sizes the Flow input as it renders and leaves its exit dot clear of the next node", async () => {
  const flow = {
    id: "t",
    name: "t",
    version: 1,
    inputs: [{ id: "ticket" }],
    start: ["a"],
    nodes: [{ id: "a", kind: "end", outcome: "done" }],
    edges: [],
  } as unknown as Flow;
  const laid = await autoLayout(flow, new Map());
  const start = laid.startPosition!;
  const next = laid.nodes[0].position!;
  // The full between-layer spacing (90) sits between the dot and the next node, as it does between other layers.
  const dotEnd = start.x + START_NODE.width + EXIT_DOT_OVERHANG;
  assert.ok(next.x - dotEnd >= 90, `dot ends at ${dotEnd}, next node starts at ${next.x}`);
});

test("Auto-arrange keeps the node spacing between stacked Human and Command nodes as they render", async () => {
  const flow = {
    id: "t",
    name: "t",
    version: 1,
    inputs: [],
    start: ["h", "c"],
    nodes: [
      { id: "h", kind: "human", name: "Approve?", title: "Approve?", choices: [{ id: "approve", name: "Approve" }, { id: "changes", name: "Request changes" }] },
      { id: "c", kind: "command", name: "Test", command: "npm test" },
    ],
    edges: [],
  } as unknown as Flow;
  const laid = await autoLayout(flow, new Map());
  const [upper, lower] = laid.nodes.map((n) => n.position!).sort((a, b) => a.y - b.y);
  assert.equal(upper.x, lower.x, "both sit in the same layer");
  // What the editor renders for both (two exits, one subtitle line each); ELK's node spacing is 48.
  const rendered = blockHeight({ exits: 2 });
  assert.equal(rendered, 129);
  assert.ok(lower.y - (upper.y + rendered) >= 48, `gap is ${lower.y - (upper.y + rendered)}px`);
});

test("a block's text lines are what the canvas draws and what Auto-arrange sizes it by: model, then a non-empty subtitle", () => {
  const opus = { agent: "claude", model: "opus" };
  const agent = (id: string, more: object = {}) => ({ id, kind: "agent", name: id, prompt: "p", exits: [{ id: "done", name: "Done" }], ...more });
  const flow = {
    id: "t",
    name: "t",
    version: 1,
    inputs: [],
    start: ["bare"],
    nodes: [
      agent("bare"),
      agent("modelled", { model: opus }),
      agent("planner", { interactionMode: "plan" }),
      agent("continued", { continueThreadOf: "modelled", interactionMode: "plan" }),
      agent("orphan", { continueThreadOf: "bare" }),
      { id: "sub", kind: "subflow", name: "Sub", flow: "" },
    ],
    edges: [],
  } as unknown as Flow;
  const kinds = (id: string) => textLinesOf(flow, flow.nodes.find((n) => n.id === id)!).map((l) => l.kind);
  assert.deepEqual(kinds("bare"), []);
  assert.deepEqual(kinds("modelled"), ["model"]);
  assert.deepEqual(kinds("planner"), ["subtitle"]);
  assert.deepEqual(kinds("continued"), ["model", "subtitle"], "a continued thread shows its thread's model");
  assert.deepEqual(kinds("orphan"), ["subtitle"], "no model anywhere: no model line");
  assert.deepEqual(kinds("sub"), [], "an empty subtitle is not drawn");
  // The canvas draws data.lines, so the editor and the estimate share one list.
  const drawn = toReactFlow(flow, new Map(), { t3Cli: true }).nodes.find((n) => n.id === "continued")!.data as FlowNodeData;
  assert.deepEqual(drawn.lines, textLinesOf(flow, flow.nodes[3]));
});
