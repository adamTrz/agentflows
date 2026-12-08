// Flow format v1. Plain JSON on disk (`flows/<id>.flow.json`); see SPEC.md for the full contract.

export type Position = { x: number; y: number };

export type Exit = { id: string; name: string; description?: string; requireReason?: boolean };

export type ModelSelection = {
  instanceId: string;
  model: string;
  options?: { id: string; value: string | boolean }[];
};

/** The option id a flow file stores a reasoning effort under (T3's name for it); a run maps it onto the agent's own. */
export const EFFORT_ID = "reasoning_effort";
/** Option ids that mean a reasoning effort on different agents. */
export const EFFORT_IDS = ["effort", EFFORT_ID];
/** The reasoning effort option among `options`, under whichever id the agent uses. */
export const effortOption = <T extends { id: string }>(options: T[] | undefined) => options?.find((o) => EFFORT_IDS.includes(o.id));

type NodeBase = { id: string; name: string; position?: Position; notes?: string };

export type AgentNode = NodeBase & {
  kind: "agent";
  prompt: string;
  exits: Exit[];
  model?: ModelSelection;
  interactionMode?: "default" | "plan";
  runtimeMode?: RuntimeMode;
  workspace?: { type: "root" } | { type: "worktree"; baseRef: string; startFromOrigin?: boolean };
  /** Continue the thread an earlier agent node used, instead of opening a new one. */
  continueThreadOf?: string;
  timeout?: string;
};

export type HumanNode = NodeBase & {
  kind: "human";
  title: string;
  choices: Exit[];
  timeout?: string;
};

/** `timeout` applies on the Flows runner only; T3 keeps its 30 minutes. */
export type CommandNode = NodeBase & { kind: "command"; command: string; cwd?: string; timeout?: string };

export type ConditionRule = {
  exit: string;
  /** Matches from the Nth arrival at this node onward. */
  fromVisit?: number;
  /** Matches when the incoming message matches this regular expression. */
  matches?: string;
};

export type ConditionNode = NodeBase & {
  kind: "condition";
  rules: (ConditionRule & { name: string })[];
};

export type JoinNode = NodeBase & { kind: "join" };

export type SubflowNode = NodeBase & { kind: "subflow"; flow: string };

export type EndNode = NodeBase & { kind: "end"; description?: string };

export type FlowNode =
  | AgentNode
  | HumanNode
  | CommandNode
  | ConditionNode
  | JoinNode
  | SubflowNode
  | EndNode;

export type NodeKind = FlowNode["kind"];

export type Edge = { from: string; exit: string; to: string };

export type FlowInput = { id: string; description?: string; required?: boolean; default?: string };

export type Flow = {
  format: "agentflows/v1";
  id: string;
  name: string;
  /** Raised by the compiler whenever the generated body changes; see the T3 replay rules. */
  version: number;
  description?: string;
  inputs: FlowInput[];
  /** Project folder or id for agent nodes; may use {{input.x}}. */
  project?: string;
  /** Runs in a fresh git worktree of `project`; subflows share it. */
  worktree?: boolean;
  model?: ModelSelection;
  start: string[];
  /** Editor-only: where the flow input pin sits. */
  startPosition?: Position;
  nodes: FlowNode[];
  edges: Edge[];
};

export const OTHERWISE = "otherwise";
export const JOIN_EXIT = "output";

export const COMMAND_EXITS: Exit[] = [
  { id: "pass", name: "Pass" },
  { id: "fail", name: "Fail" },
];

/** Exits of a node. Subflow exits are the child flow's end nodes, so they need the library. */
export function exitsOf(node: FlowNode, library?: Map<string, Flow>): Exit[] {
  switch (node.kind) {
    case "agent":
      return node.exits;
    case "human":
      return node.timeout ? [...node.choices, { id: "timeout", name: "No answer in time" }] : node.choices;
    case "command":
      return COMMAND_EXITS;
    case "condition":
      return [...node.rules.map((r) => ({ id: r.exit, name: r.name })), { id: OTHERWISE, name: "Otherwise" }];
    case "join":
      return [{ id: JOIN_EXIT, name: "Output" }];
    case "subflow": {
      const child = library?.get(node.flow);
      if (!child) return [];
      return child.nodes.filter((n) => n.kind === "end").map((n) => ({ id: n.id, name: n.name }));
    }
    case "end":
      return [];
  }
}

/** Distinct nodes wired into a join; a join fires once each has delivered. */
export function joinSources(flow: Flow, joinId: string): string[] {
  return [...new Set(flow.edges.filter((e) => e.to === joinId).map((e) => e.from))];
}

/** How an agent step answers its agent's permission requests (decision 5). */
export const RUNTIME_MODES = ["full-access", "auto", "auto-accept-edits", "approval-required"] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];
/** The modes that approve every permission request; anything else asks a person. */
export const APPROVING_MODES: readonly RuntimeMode[] = ["full-access", "auto", "auto-accept-edits"];
export const isRuntimeMode = (v: unknown): v is RuntimeMode => RUNTIME_MODES.includes(v as RuntimeMode);
/**
 * The mode of an agent node that sets none, when config.json names no other (#127): agents read PR and ticket text that
 * anyone can write, so they ask before they act unless the flow or the user opts into more.
 */
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "approval-required";

/** The mode each agent step of a flow, subflows included, runs in, and where it comes from; for the Start dialog. */
export type StepMode = { flowId: string; nodeId: string; name: string; mode: RuntimeMode; from: "node" | "default" | "continued" };

export function agentStepModes(flowId: string, library: Map<string, Flow>, defaultMode: RuntimeMode = DEFAULT_RUNTIME_MODE): StepMode[] {
  const out: StepMode[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    const flow = library.get(id);
    if (!flow || seen.has(id)) return;
    seen.add(id);
    const own = (n: AgentNode): Pick<StepMode, "mode" | "from"> => (n.runtimeMode ? { mode: n.runtimeMode, from: "node" } : { mode: defaultMode, from: "default" });
    for (const node of flow.nodes) {
      if (node.kind === "subflow") visit(node.flow);
      if (node.kind !== "agent") continue;
      // A continued thread keeps the session its opener started, mode included; the opener is the first node up the chain
      // that continues no other node (A <- B <- C runs C in A's mode).
      let opener: AgentNode = node;
      for (const visited = new Set([node.id]); opener.continueThreadOf && opener.continueThreadOf !== opener.id; ) {
        const next = flow.nodes.find((n): n is AgentNode => n.kind === "agent" && n.id === opener.continueThreadOf);
        if (!next || visited.has(next.id)) break;
        visited.add(next.id);
        opener = next;
      }
      const mode = opener !== node ? { mode: own(opener).mode, from: "continued" as const } : own(node);
      out.push({ flowId: id, nodeId: node.id, name: node.name, ...mode });
    }
  };
  visit(flowId);
  return out;
}

/** The node a journaled step name belongs to: `review@1.0#2` -> `review`, and T3's invoke launch `implement/start` -> `implement`. */
export function nodeIdOfStep(stepName: string): string {
  return stepName.split(/[@#/]/)[0];
}

/** The runner asks an agent step's permission questions as `<step>/permission-<n>`; they belong to that step's node. */
export function isPermissionStep(stepName: string): boolean {
  return /\/permission-\d+$/.test(stepName);
}

/** T3 journals an invoke's launch as `<step>/start` next to the step itself, which carries the status: not a visit of its own. */
export function isLaunchStep(stepName: string): boolean {
  return stepName.includes("/") && !isPermissionStep(stepName);
}

/** Which layer of the flow library a flow comes from: the package's examples, the user's data folder, or the active project's `.agentflows/flows`. */
export type FlowSource = "built-in" | "personal" | "project";
