import type { Edge as RFEdge, Node as RFNode } from "@xyflow/react";
import { exitsOf, isLaunchStep, isPermissionStep, nodeIdOfStep, type Exit, type Flow, type FlowNode } from "../../src/model/flow.ts";
import type { RunStep, RunView } from "../../src/model/run.ts";
import type { Issue } from "../../src/model/validate.ts";
import { blockThreadWord, type ThreadWord } from "./hostText.ts";

export const START_ID = "__start";

export type NodeRun = { status: "running" | "waiting" | "completed" | "failed"; visits: number; steps: RunStep[] };
// A node that continues a thread runs on the model of the node that opened it.
const modelOf = (flow: Flow, node: FlowNode, seen = new Set<string>()): Flow["model"] => {
  if (node.kind !== "agent") return undefined;
  const source = node.continueThreadOf && flow.nodes.find((n) => n.id === node.continueThreadOf);
  if (source && source !== node && !seen.has(source.id)) return modelOf(flow, source, seen.add(node.id));
  return node.model ?? flow.model;
};

export type FlowNodeData = { node: FlowNode; exits: Exit[]; run?: NodeRun; issueCount: number; takenExits: Set<string>; model?: Flow["model"]; threadWord: ThreadWord };
export type StartNodeData = { inputs: string[] };

/** The exit a finished step took, read from its journaled result. */
export function exitOfStep(node: FlowNode, step: RunStep): string | undefined {
  if (step.status !== "completed") return undefined;
  const r = step.result as any;
  switch (node.kind) {
    case "agent":
      return r?.value?.exit;
    case "human":
      return r?.choice;
    case "command":
      return r?.code === 0 ? "pass" : "fail";
    case "condition":
      return typeof r === "string" ? r : undefined;
    case "join":
      return "output";
    case "subflow":
      return r?.value?.ending;
    default:
      return undefined;
  }
}

export function nodeRuns(flow: Flow, detail: RunView | undefined): Map<string, NodeRun> {
  const runs = new Map<string, NodeRun>();
  if (!detail) return runs;
  for (const step of detail.steps) {
    if (isLaunchStep(step.name)) continue;
    const id = nodeIdOfStep(step.name);
    if (!flow.nodes.some((n) => n.id === id)) continue;
    const entry = runs.get(id) ?? { status: "completed", visits: 0, steps: [] };
    entry.steps.push(step);
    // A permission question shows on its agent step's node but is not a visit of its own.
    entry.visits = entry.steps.filter((s) => !isPermissionStep(s.name)).length;
    // A live visit wins over finished ones, so a node running in a loop shows as running; an open question makes it waiting.
    const live = entry.steps.filter((s) => s.status === "running");
    entry.status = live.some((s) => s.kind === "ask") ? "waiting" : live.length ? "running" : entry.steps.some((s) => s.status === "failed") ? "failed" : "completed";
    runs.set(id, entry);
  }
  return runs;
}

/** How many issues each node has, for the dot on the node: an issue is a node's when its path is under `nodes[i]`. */
export function issuesByNode(flow: Flow, issues: Issue[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of issues) {
    const id = flow.nodes[Number(/^nodes\[(\d+)\]/.exec(i.path)?.[1] ?? NaN)]?.id;
    if (id !== undefined) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}

export function toReactFlow(
  flow: Flow,
  library: Map<string, Flow>,
  opts: { issuesByNode?: Map<string, number>; detail?: RunView; selected?: string | null; t3Cli: boolean },
): { nodes: RFNode[]; edges: RFEdge[] } {
  const runs = nodeRuns(flow, opts.detail);
  const taken = new Set<string>();
  for (const node of flow.nodes)
    for (const step of runs.get(node.id)?.steps ?? []) {
      const exit = exitOfStep(node, step);
      if (exit) taken.add(`${node.id}/${exit}`);
    }
  const nodes: RFNode[] = [
    {
      id: START_ID,
      type: "start",
      position: flow.startPosition ?? { x: -200, y: 0 },
      data: { inputs: flow.inputs.map((i) => i.id) } satisfies StartNodeData,
      deletable: false,
    },
    ...flow.nodes.map((node, i) => ({
      id: node.id,
      type: "flow",
      position: node.position ?? { x: i * 280, y: 0 },
      selected: opts.selected === node.id,
      data: {
        node,
        exits: exitsOf(node, library),
        run: runs.get(node.id),
        issueCount: opts.issuesByNode?.get(node.id) ?? 0,
        takenExits: taken,
        model: modelOf(flow, node),
        threadWord: blockThreadWord(opts.t3Cli, opts.detail?.source),
      } satisfies FlowNodeData,
    })),
  ];
  const live = !!opts.detail;
  const edges: RFEdge[] = [
    ...flow.start.map((to) => ({
      id: `${START_ID}->${to}`,
      source: START_ID,
      sourceHandle: "start",
      target: to,
      animated: live && !runs.get(to),
      className: live && runs.get(to) ? "taken" : undefined,
    })),
    ...flow.edges.map((e) => {
      const wasTaken = taken.has(`${e.from}/${e.exit}`);
      return {
        id: `${e.from}/${e.exit}->${e.to}`,
        source: e.from,
        sourceHandle: e.exit,
        target: e.to,
        className: live ? (wasTaken ? "taken" : "idle") : undefined,
        animated: live && wasTaken && runs.get(e.to)?.status === "running",
      };
    }),
  ];
  return { nodes, edges };
}
