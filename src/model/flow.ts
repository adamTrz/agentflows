// Flow format v1. Plain JSON on disk (`flows/<id>.flow.json`); see SPEC.md for the full contract.

export type Position = { x: number; y: number };

export type Exit = { id: string; name: string; description?: string; requireReason?: boolean };

export type ModelSelection = {
  instanceId: string;
  model: string;
  options?: { id: string; value: string | boolean }[];
};

type NodeBase = { id: string; name: string; position?: Position; notes?: string };

/**
 * Agent and command nodes may try again (#74): `retries` more attempts after the first, `retryDelay` apart. An agent
 * attempt fails when its step fails (an error, a timeout, no valid result); a command attempt fails on a non-zero exit code.
 */
type Retrying = { retries?: number; retryDelay?: string };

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
  /** Skills this step's prompt relies on, on top of the flow's `skills` (#45). */
  skills?: string[];
} & Retrying;

export type HumanNode = NodeBase & {
  kind: "human";
  title: string;
  choices: Exit[];
  timeout?: string;
};

/**
 * `timeout` applies on the Flows runner only; T3 keeps its 30 minutes. `passMessage` (#403) passes the incoming message on
 * after the command's result, below a `---` line, instead of replacing it; off by default.
 */
export type CommandNode = NodeBase & { kind: "command"; command: string; cwd?: string; timeout?: string; passMessage?: boolean } & Retrying;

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

export type SubflowNode = NodeBase & {
  kind: "subflow";
  flow: string;
  /**
   * Child input id -> a template rendered in the parent's context when the node runs (#410), such as
   * `{ ticket: "{{input.issue}}" }`. Inputs it leaves out still pass by id; a mapped one wins over a parent input of that id.
   */
  inputs?: Record<string, string>;
};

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
  /** Skills every agent step of this flow relies on; a node adds its own (#45). A name is `skill` or `plugin:skill`. */
  skills?: string[];
  start: string[];
  /** Editor-only: where the flow input pin sits. */
  startPosition?: Position;
  nodes: FlowNode[];
  edges: Edge[];
};

export const OTHERWISE = "otherwise";
export const JOIN_EXIT = "output";

/**
 * The exit an agent node takes when its last attempt fails, only when it is wired; unwired, the run pauses as before (#74).
 * A node that lists its own `failed` exit keeps that one for its agent to choose, and has no failure exit.
 */
export const FAILED_EXIT: Exit = { id: "failed", name: "Failed" };

/** Whether this agent node has the failed exit, which it lacks when it lists its own `failed`. */
export const canTakeFailedExit = (node: AgentNode) => !node.exits.some((x) => x.id === FAILED_EXIT.id);

/** Whether a failure of this agent node takes its failed exit instead of pausing the run. */
export const failedExitWired = (flow: Flow, node: AgentNode) =>
  canTakeFailedExit(node) && flow.edges.some((e) => e.from === node.id && e.exit === FAILED_EXIT.id);

export const COMMAND_EXITS: Exit[] = [
  { id: "pass", name: "Pass" },
  { id: "fail", name: "Fail" },
];

/** Exits of a node. Subflow exits are the child flow's end nodes, so they need the library. */
export function exitsOf(node: FlowNode, library?: Map<string, Flow>): Exit[] {
  switch (node.kind) {
    case "agent":
      return canTakeFailedExit(node) ? [...node.exits, FAILED_EXIT] : node.exits;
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

/** How an agent step answers its agent's permission requests (ADR-0006). */
export const RUNTIME_MODES = ["full-access", "auto", "auto-accept-edits", "approval-required"] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];
/** The modes that approve every permission request; anything else asks a person, except for the runner's own submit_output, which it allows itself (#273). */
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

/** A retry of an agent or command step: `<step>/attempt-<n>`, from the second attempt on. Not a visit of its own. */
export function isAttemptStep(stepName: string): boolean {
  return /\/attempt-\d+$/.test(stepName);
}

/**
 * Which attempt a step is (1 for the first) and the step it retries: `build#2/attempt-3` -> `build#2`, 3. A permission
 * question belongs to its attempt: `build/attempt-2/permission-1` -> `build`, 2.
 */
export function attemptOf(stepName: string): { step: string; attempt: number } {
  const m = /^(.*)\/attempt-(\d+)$/.exec(stepName.replace(/\/permission-\d+$/, ""));
  return m ? { step: m[1], attempt: Number(m[2]) } : { step: stepName.replace(/\/permission-\d+$/, ""), attempt: 1 };
}

/** The attempt an `<attempt>/outcome` step journals, and whether it failed; undefined for any other step. */
export function outcomeOf(step: { name: string; status: string; result: unknown }): { attempt: string; failed: boolean } | undefined {
  if (!step.name.endsWith("/outcome") || step.status !== "completed") return undefined;
  return { attempt: step.name.slice(0, -"/outcome".length), failed: (step.result as { ok?: boolean } | null)?.ok === false };
}

/** The node a journaled step name belongs to: `review@1.0#2` -> `review`, and T3's invoke launch `implement/start` -> `implement`. */
export function nodeIdOfStep(stepName: string): string {
  return stepName.split(/[@#/]/)[0];
}

/** The runner asks an agent step's permission questions as `<step>/permission-<n>`; they belong to that step's node. */
export function isPermissionStep(stepName: string): boolean {
  return /\/permission-\d+$/.test(stepName);
}

/**
 * T3 journals an invoke's launch as `<step>/start` next to the step itself, which carries the status: not a visit of its
 * own. The same goes for a retrying step's bookkeeping, `<step>/outcome` and `<step>/wait` (#74). Attempts are shown.
 */
export function isLaunchStep(stepName: string): boolean {
  return stepName.includes("/") && !isPermissionStep(stepName) && !isAttemptStep(stepName);
}

/** The skills an agent step relies on: its flow's, then its own, each name once (#45). */
export const stepSkills = (flow: Flow, node: AgentNode): string[] => [...new Set([...(flow.skills ?? []), ...(node.skills ?? [])])];

/** Which layer of the flow library a flow comes from: the package's examples, the user's data folder, or the active project's `.agentflows/flows`. */
export type FlowSource = "built-in" | "personal" | "project";
