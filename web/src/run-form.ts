// The Run dialog's logic (#525): readable input labels, which inputs only a subflow uses, and the agent, model and
// effort each agent step runs on under the dialog's agent pick. `node --test` can't import .tsx, so it lives here.
import { agentStepModes, DEFAULT_RUNTIME_MODE, type AgentNode, type Flow, type FlowInput, type RuntimeMode, type StepMode } from "../../src/model/flow.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";
import { agentOf, effortOf, modelName, modelOf } from "./models.ts";

/** A readable label for an input id: `base_ref` and `baseRef` read "Base ref". */
export function inputLabel(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Template paths may hold "-" and ".", so an id ends where no path character follows (`{{input.base}}`, not `{{input.base-ref}}`).
const uses = (text: string, id: string) => new RegExp(`\\{\\{\\s*input\\.${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_.-])`).test(text);

/** What a flow reads itself outside its steps: its project, and the base a worktree run branches from. */
const flowText = (flow: Flow) => `${flow.project ?? ""} ${flow.worktree ? "{{input.base}}" : ""}`;

/** The names of the steps whose fields read `{{input.<id>}}`, in `flowId` and the subflows it runs, prefixed by their subflow's name. */
export function stepsUsing(flowId: string, library: Map<string, Flow>, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (fid: string, prefix: string) => {
    const flow = library.get(fid);
    if (!flow || seen.has(fid)) return;
    seen.add(fid);
    if (uses(flowText(flow), id)) out.push(`${prefix}${flow.worktree ? "the run's project and worktree" : "the run's project folder"}`);
    for (const node of flow.nodes) {
      if (node.kind === "subflow") visit(node.flow, `${flow.id === flowId ? "" : prefix}${node.name || library.get(node.flow)?.name || node.flow}: `);
      else if (uses(JSON.stringify(node), id)) out.push(`${prefix}${node.name || node.id}`);
    }
  };
  visit(flowId, "");
  return out;
}

export type InputGroups = {
  /** Inputs the flow reads itself (or that nothing reads). */
  own: FlowInput[];
  /** Inputs only the flow's subflows read, with the names of those subflows. */
  passedOn: { inputs: FlowInput[]; subflows: string[] };
};

/** Splits the flow's inputs into those it reads itself and those only its subflows read, which the dialog folds away. */
export function inputGroups(flow: Flow, library: Map<string, Flow>): InputGroups {
  const lib = new Map(library).set(flow.id, flow);
  const ownText = JSON.stringify([flowText(flow), ...flow.nodes.filter((n) => n.kind !== "subflow")]);
  const subflows = flow.nodes.flatMap((n) => (n.kind === "subflow" ? [n] : []));
  const own: FlowInput[] = [];
  const passed: FlowInput[] = [];
  const names = new Set<string>();
  for (const input of flow.inputs) {
    const readers = uses(ownText, input.id) ? [] : subflows.filter((s) => stepsUsing(s.flow, lib, input.id).length);
    if (!readers.length || input.required) own.push(input);
    else {
      passed.push(input);
      for (const s of readers) names.add(s.name || lib.get(s.flow)?.name || s.flow);
    }
  }
  return { own, passedOn: { inputs: passed, subflows: [...names] } };
}

/** The dialog's agent pick: no agent runs each step as the flow sets it; an agent with no model is that agent's default. */
export type AgentPick = { agent: string; model: string };

export type StepRow = StepMode & {
  /** The step's name, prefixed by its subflow's name when it is in one. */
  label: string;
  agent: string | null;
  /** The model's display name; null means the agent's default when `agent` is set, and no model at all when it is null. */
  model: string | null;
  effort: string | null;
  /** Why it runs there: the flow's model, or the dialog's pick. */
  why: "flow" | "picked";
};

/** The model a step runs on as its flow sets it. */
function stepModel(lib: Map<string, Flow>, s: Pick<StepMode, "flowId" | "nodeId">) {
  const flow = lib.get(s.flowId);
  const node = flow?.nodes.find((n): n is AgentNode => n.kind === "agent" && n.id === s.nodeId);
  return flow && node ? modelOf(flow, node) : undefined;
}

/** The agent config's name for an instance id, from detection when it has answered, else from the id's provider. */
export function agentName(instanceId: string, agents: AgentModels[] | null): string {
  return agents?.find((a) => a.instanceIds.includes(instanceId))?.id ?? agentOf(instanceId) ?? instanceId;
}

/**
 * Each agent step of the flow and its subflows: its runtime mode and the agent, model and effort it runs on under `pick`.
 * A picked agent with no model runs each step on that agent's default model. The effort column is the step's own,
 * which the runner passes on as it is today.
 */
export function stepRows(flow: Flow, library: Map<string, Flow>, pick: AgentPick, agents: AgentModels[] | null, runtimeMode: RuntimeMode | null): StepRow[] {
  const lib = new Map(library).set(flow.id, flow);
  return agentStepModes(flow.id, lib, runtimeMode ?? DEFAULT_RUNTIME_MODE).map((s) => {
    const m = stepModel(lib, s);
    const label = s.flowId === flow.id ? s.name : `${lib.get(s.flowId)?.name ?? s.flowId}: ${s.name}`;
    const effort = m ? effortOf(m) : null;
    if (pick.agent) return { ...s, label, agent: pick.agent, model: pick.model ? modelName(pick.model) : null, effort, why: "picked" };
    return { ...s, label, agent: m ? agentName(m.instanceId, agents) : null, model: m?.model ? modelName(m.model) : null, effort, why: "flow" };
  });
}

/** The models the flow names, as "<agent> · <model>", with how many steps use each, most used first. */
export function flowModels(rows: StepRow[]): { text: string; steps: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (!r.agent) continue;
    const text = `${r.agent} · ${r.model ?? "its default"}`;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts].map(([text, steps]) => ({ text, steps })).sort((a, b) => b.steps - a.steps);
}

/** The picker button's text for a pick. */
export function pickSummary(pick: AgentPick, rows: StepRow[]): string {
  if (pick.agent) return `Every step on ${pick.agent} · ${pick.model ? modelName(pick.model) : `${pick.agent}'s default model`}`;
  const models = flowModels(rows);
  const agents = new Set(rows.map((r) => r.agent).filter(Boolean));
  if (!models.length) return "As the flow sets them · no step names a model";
  return `As the flow sets them · ${models.length} model${models.length === 1 ? "" : "s"} on ${agents.size} agent${agents.size === 1 ? "" : "s"}`;
}

/**
 * The models the picker lists for an agent: those its session lists, else the models the flow's steps name for it,
 * so an agent that lists none over ACP still offers the flow's own. Matches `query` on slug or display name.
 */
export function pickerModels(agent: string, agents: AgentModels[] | null, rows: StepRow[], flow: Flow, library: Map<string, Flow>, query: string): { slug: string; name: string; steps: number }[] {
  const lib = new Map(library).set(flow.id, flow);
  const named = new Map<string, number>();
  for (const r of rows) {
    const m = stepModel(lib, r);
    if (m?.model && agentName(m.instanceId, agents) === agent) named.set(m.model, (named.get(m.model) ?? 0) + 1);
  }
  const listed = agents?.find((a) => a.id === agent)?.models;
  const slugs = listed ?? [...named.keys()];
  const q = query.trim().toLowerCase();
  return slugs
    .map((slug) => ({ slug, name: modelName(slug), steps: named.get(slug) ?? 0 }))
    .filter((m) => !q || m.slug.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
}

/** "copilot · GPT-6.1 Terra": a model with the agent it runs on, so a Copilot step on a Claude model doesn't read as Claude. */
export function agentModelText(agent: string | null | undefined, model: string | null | undefined): string {
  const m = model ? modelName(model) : "its default model";
  return agent ? `${agent} · ${m}` : m;
}

/** The start body's agent fields: the pick on the Flows runner, nothing for "Flow" or another mode. */
export function startAgent(mode: string, pick: AgentPick): { agent?: string; model?: string } {
  return mode === "runner" && pick.agent ? { agent: pick.agent, ...(pick.model ? { model: pick.model } : {}) } : {};
}
