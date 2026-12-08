// The agent inspector's runtime mode and workspace fields (#168): what each choice writes to the node, and the default an
// unset field leaves to the runner.
import { DEFAULT_RUNTIME_MODE, isRuntimeMode, type AgentNode, type Flow, type RuntimeMode } from "../../src/model/flow.ts";

type Workspace = NonNullable<AgentNode["workspace"]>;
/** What the inspector needs from the server's settings to name the default mode. */
export type ModeSettings = { runtimeMode: RuntimeMode | null; runtimeModeSet: boolean } | null;

/** The base a new worktree starts from until the user names another; a base left empty goes back to it. */
export const DEFAULT_BASE_REF = "main";

/** The base to save when the box loses focus: the typed ref without surrounding spaces, or the default when none is left. */
export const committedBaseRef = (typed: string): string => typed.trim() || DEFAULT_BASE_REF;

/** What the runtime modes do; the inspector and the Start dialog both say it. */
export const RUNTIME_MODE_HINT = "approval-required asks you on the step's node before the agent acts; the other modes approve every request.";

/** The "Default" option's label: the mode a step without one runs in, and where that mode comes from. */
export function runtimeModeDefault(settings: ModeSettings): string {
  if (!settings) return `Default (${DEFAULT_RUNTIME_MODE} unless config.json names another)`;
  if (!settings.runtimeMode) return "Default (config.json names an unknown mode)";
  return `Default (${settings.runtimeMode}, ${settings.runtimeModeSet ? "from config.json" : "built in"})`;
}

/** The node's runtime mode for a select value; "" clears it. */
export const runtimeModePatch = (value: string): Pick<AgentNode, "runtimeMode"> => ({ runtimeMode: isRuntimeMode(value) ? value : undefined });

/** The "Default" option's label: where a step without a workspace works. The runner gives it the worktree the run already
 * has (a calling flow's, or the one a `worktree` flow makes) and the project folder only when there is none. */
export const workspaceDefault = (flow: Pick<Flow, "worktree">): string =>
  flow.worktree ? "Default (the run's worktree)" : "Default (the project folder, unless a flow calling this one runs in a worktree)";

/** The node's workspace for a select value; switching to a worktree keeps a base already typed. */
export function workspacePatch(choice: string, current: AgentNode["workspace"]): Pick<AgentNode, "workspace"> {
  if (choice === "root") return { workspace: { type: "root" } };
  if (choice === "worktree") return { workspace: current?.type === "worktree" ? current : { type: "worktree", baseRef: DEFAULT_BASE_REF } };
  return { workspace: undefined };
}

/** The node's worktree workspace with one field changed. */
export const worktreePatch = (current: Extract<Workspace, { type: "worktree" }>, change: { baseRef?: string; startFromOrigin?: boolean }): Pick<AgentNode, "workspace"> => {
  const next = { ...current, ...change };
  if (!next.startFromOrigin) delete next.startFromOrigin;
  return { workspace: next };
};

/** The name of the node whose thread this one continues, when that is another node: it then keeps that node's mode and workspace. */
export function continuedFrom(node: AgentNode, flow: Flow): string | undefined {
  if (!node.continueThreadOf || node.continueThreadOf === node.id) return undefined;
  return flow.nodes.find((n) => n.id === node.continueThreadOf)?.name ?? node.continueThreadOf;
}
