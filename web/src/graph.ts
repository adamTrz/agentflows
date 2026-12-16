import type { Edge as RFEdge, Node as RFNode } from "@xyflow/react";
import { attemptOf, exitsOf, FAILED_EXIT, isAttemptStep, outcomeOf, isLaunchStep, isPermissionStep, nodeIdOfStep, type Exit, type Flow, type FlowNode, type ModelSelection } from "../../src/model/flow.ts";
import type { RunStep, RunView } from "../../src/model/run.ts";
import type { Issue } from "../../src/model/validate.ts";
import type { NeedsYouIn } from "../../src/runs/open-runs.ts";
import { lastStep, stepFailure } from "./failure.ts";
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

export type FlowNodeData = { node: FlowNode; exits: Exit[]; run?: NodeRun; issueCount: number; takenExits: Set<string>; lines: TextLine[] };
export type StartNodeData = { inputs: string[] };

function subtitleOf(node: FlowNode, threadWord: ThreadWord): string {
  switch (node.kind) {
    case "agent":
      return [node.interactionMode === "plan" ? "plan mode" : null, node.continueThreadOf ? `same ${threadWord}` : null]
        .filter(Boolean)
        .join(" · ");
    case "human":
      return node.title;
    case "command":
      return `$ ${node.command}`;
    case "condition":
      return node.rules.map((r) => (r.fromVisit ? `visit ${r.fromVisit}+` : `/${r.matches}/`)).join(", ") || "no rules";
    case "subflow":
      return node.flow;
    case "join":
      return "all branches in";
    case "end":
      return node.description ?? "ending";
  }
}

export type TextLine = { kind: "model"; model: ModelSelection } | { kind: "subtitle"; text: string };

/**
 * The text lines a block shows under its name, top to bottom: an agent's model (its own, its thread's or the
 * flow's), then the subtitle when it is not empty. nodes.tsx draws exactly these, and Auto-arrange sizes each
 * block by how many there are (#240), so the two can't drift.
 */
export function textLinesOf(flow: Flow, node: FlowNode, threadWord: ThreadWord = "thread"): TextLine[] {
  const model = modelOf(flow, node);
  const text = subtitleOf(node, threadWord);
  return [...(model ? [{ kind: "model" as const, model }] : []), ...(text ? [{ kind: "subtitle" as const, text }] : [])];
}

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

/**
 * The exit a step shows in the Inspector: the step's own exit, or the failed exit for the final attempt the run caught into it
 * (#212). `failedAttempts` is `failedAttemptSteps` of the run: the caught attempts and their permission questions, which took no exit.
 */
export function shownExitOfStep(node: FlowNode, step: RunStep, failedAttempts: Set<string>): string | undefined {
  if (failedAttempts.has(step.name) && !isPermissionStep(step.name)) return FAILED_EXIT.id;
  return exitOfStep(node, step);
}

/** Attempts a later attempt of the same step replaced (#74), with their permission questions: their failure and their exit are not the node's. */
export function retriedSteps(steps: RunStep[]): Set<string> {
  const attempts = steps.map((s) => ({ name: s.name, ...attemptOf(s.name) }));
  const last = new Map<string, number>();
  for (const a of attempts) last.set(a.step, Math.max(last.get(a.step) ?? 0, a.attempt));
  return new Set(attempts.filter((a) => a.attempt < last.get(a.step)!).map((a) => a.name));
}

/**
 * Journaled steps of a failed, final attempt (#74): every attempt whose `<attempt>/outcome` completed with `ok: false` and that
 * no later attempt of the same step replaced, plus that attempt's permission questions. Reads only the journal, not the flow:
 * a run journals a failed outcome only when it caught the failure into the node's failed exit, but whether today's flow still
 * wires that exit is the caller's question.
 */
export function failedAttemptSteps(steps: RunStep[], retried = retriedSteps(steps)): Set<string> {
  const key = (name: string) => {
    const { step, attempt } = attemptOf(name);
    return `${step}#${attempt}`;
  };
  const attempts = steps.flatMap((s) => {
    const o = outcomeOf(s);
    return o?.failed && !retried.has(o.attempt) ? [o.attempt] : [];
  });
  const keys = new Set(attempts.map(key));
  return new Set([...attempts, ...steps.filter((s) => keys.has(key(s.name))).map((s) => s.name)]);
}

export function nodeRuns(flow: Flow, detail: (RunView & { needsYouIn?: NeedsYouIn | null }) | undefined): Map<string, NodeRun> {
  const runs = new Map<string, NodeRun>();
  if (!detail) return runs;
  const retried = retriedSteps(detail.steps);
  // A failure that a retry or the failed exit handled does not make the node a problem.
  const handled = new Set([...retried, ...failedAttemptSteps(detail.steps, retried)]);
  for (const step of detail.steps) {
    if (isLaunchStep(step.name)) continue;
    const id = nodeIdOfStep(step.name);
    if (!flow.nodes.some((n) => n.id === id)) continue;
    const entry = runs.get(id) ?? { status: "completed", visits: 0, steps: [] };
    entry.steps.push(step);
    // A permission question or a retry shows on its step's node but is not a visit of its own.
    entry.visits = entry.steps.filter((s) => !isPermissionStep(s.name) && !isAttemptStep(s.name)).length;
    // A live visit wins over finished ones, so a node running in a loop shows as running; an open question makes it waiting.
    const live = entry.steps.filter((s) => s.status === "running");
    entry.status = live.some((s) => s.kind === "ask") ? "waiting" : live.length ? "running" : entry.steps.some((s) => s.status === "failed" && !handled.has(s.name)) ? "failed" : "completed";
    runs.set(id, entry);
  }
  // A command step always completes, with its exit code in the result, so a non-zero exit the flow doesn't handle shows
  // as failed by the same rule as the Inspector's "Why it failed" (#401).
  const last = lastStep(detail.steps);
  for (const [id, entry] of runs) {
    const node = flow.nodes.find((n) => n.id === id);
    // The last attempt of the last visit: a retry journals as `<step>/attempt-<n>` after the attempts it replaced.
    const visit = entry.steps.findLast((s) => !isPermissionStep(s.name) && !s.name.endsWith("/outcome"));
    if (entry.status !== "completed" || node?.kind !== "command" || !visit || !detail.run) continue;
    if (stepFailure(flow, node, visit, detail.run, visit === last)) entry.status = "failed";
  }
  // A question open in a child run waits on the Subflow node it runs under (#480).
  const asking = detail.needsYouIn ? runs.get(nodeIdOfStep(detail.needsYouIn.via.step)) : undefined;
  if (asking?.status === "running") asking.status = "waiting";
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
  const retried = retriedSteps(opts.detail?.steps ?? []);
  const taken = new Set<string>();
  for (const node of flow.nodes)
    for (const step of runs.get(node.id)?.steps ?? []) {
      const exit = retried.has(step.name) ? undefined : exitOfStep(node, step);
      if (exit) taken.add(`${node.id}/${exit}`);
    }
  for (const name of failedAttemptSteps(opts.detail?.steps ?? [], retried)) taken.add(`${nodeIdOfStep(name)}/${FAILED_EXIT.id}`);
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
        lines: textLinesOf(flow, node, blockThreadWord(opts.t3Cli, opts.detail?.source)),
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
