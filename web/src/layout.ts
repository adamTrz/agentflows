import ELK from "elkjs/lib/elk.bundled.js";
import { exitsOf, type Flow, type FlowNode } from "../../src/model/flow.ts";
import { START_ID } from "./graph.ts";
import { blockHeight, EXIT_DOT_OVERHANG, NODE_WIDTH, START_NODE } from "./placement.ts";

const elk = new ELK();

/** Text lines under the name, as nodes.tsx renders them: an agent shows its model, and a subtitle only in plan mode or when it continues a thread. */
const linesOf = (node: FlowNode, flow: Flow) =>
  node.kind !== "agent"
    ? 1
    : (node.model || flow.model || node.continueThreadOf ? 1 : 0) + (node.interactionMode === "plan" || node.continueThreadOf ? 1 : 0);

// ELK options: layered, left to right, orthogonal wires.
const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "48",
  "elk.layered.spacing.nodeNodeBetweenLayers": "90",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
  "elk.randomSeed": "1",
};

/** Returns the flow with every node (and the start pin) placed by ELK. */
export async function autoLayout(flow: Flow, library: Map<string, Flow>): Promise<Flow> {
  // Model order = DFS from the start, so back edges (correction loops) are the ones ELK reverses.
  const order: string[] = [];
  const visit = (id: string) => {
    if (order.includes(id)) return;
    order.push(id);
    for (const e of flow.edges) if (e.from === id) visit(e.to);
  };
  flow.start.forEach(visit);
  flow.nodes.forEach((n) => visit(n.id));
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const graph = await elk.layout({
    id: "root",
    layoutOptions: OPTIONS,
    children: [
      // The start node as it renders, plus its exit dot, so the next layer leaves the dot free to drag from.
      { id: START_ID, width: START_NODE.width + EXIT_DOT_OVERHANG, height: START_NODE.height },
      ...order.map((id) => ({ id, width: NODE_WIDTH, height: blockHeight({ exits: exitsOf(byId.get(id)!, library).length, lines: linesOf(byId.get(id)!, flow) }) })),
    ],
    edges: [
      ...flow.start.map((to, i) => ({ id: `s${i}`, sources: [START_ID], targets: [to] })),
      ...flow.edges.map((e, i) => ({ id: `e${i}`, sources: [e.from], targets: [e.to] })),
    ],
  });
  const placed = new Map(graph.children!.map((c) => [c.id, { x: Math.round(c.x!), y: Math.round(c.y!) }]));
  return {
    ...flow,
    nodes: flow.nodes.map((n) => ({ ...n, position: placed.get(n.id) })),
    startPosition: placed.get(START_ID),
  } as Flow;
}
