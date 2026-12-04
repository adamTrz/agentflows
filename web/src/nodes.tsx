import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { ModelSelection, NodeKind } from "../../src/model/flow.ts";
import { isQueued, QUEUED } from "../../src/model/run.ts";
import type { FlowNodeData, StartNodeData } from "./graph.ts";
import { ModelIcon } from "./modelIcons.tsx";
import { effortOf, modelName } from "./models.ts";

export const KIND_LABEL: Record<NodeKind, string> = {
  agent: "Agent",
  human: "Human",
  command: "Command",
  condition: "Condition",
  join: "Join",
  subflow: "Subflow",
  end: "End",
};

export const KIND_HINT: Record<NodeKind, string> = {
  agent: "An agent works in a T3 thread and picks an exit",
  human: "A person approves or decides",
  command: "A shell command; exit code picks pass or fail",
  condition: "Routes by visit count or message text; bounds loops",
  join: "Waits for every incoming branch",
  subflow: "Runs another flow; its endings are the exits",
  end: "A named ending of the flow",
};

const STATUS_LABEL = { running: "Working", waiting: "Needs you", completed: "Done", failed: "Problem" } as const;

function subtitle(d: FlowNodeData): string {
  const n = d.node;
  switch (n.kind) {
    case "agent":
      return [n.interactionMode === "plan" ? "plan mode" : null, n.continueThreadOf ? "same thread" : null]
        .filter(Boolean)
        .join(" · ");
    case "human":
      return n.title;
    case "command":
      return `$ ${n.command}`;
    case "condition":
      return n.rules.map((r) => (r.fromVisit ? `visit ${r.fromVisit}+` : `/${r.matches}/`)).join(", ") || "no rules";
    case "subflow":
      return n.flow;
    case "join":
      return "all branches in";
    case "end":
      return n.description ?? "ending";
  }
}

function ModelLine({ model }: { model?: ModelSelection }) {
  if (!model) return null;
  const effort = effortOf(model);
  return (
    <div className="node-model">
      <ModelIcon model={model} />
      <span>{modelName(model.model)}</span>
      {effort && <span className="node-effort">{effort}</span>}
    </div>
  );
}

export function FlowNodeView({ data, selected }: NodeProps) {
  const d = data as FlowNodeData;
  const { node, exits, run } = d;
  return (
    <div className={`node kind-${node.kind} ${selected ? "selected" : ""} ${run ? `run-${run.status}` : ""}`}>
      <Handle type="target" position={Position.Left} className="in" />
      <div className="node-head">
        <span className={`kind-chip chip-${node.kind}`}>{KIND_LABEL[node.kind]}</span>
        {d.issueCount > 0 && <span className="issue-dot" title={`${d.issueCount} readiness issue(s)`}>{d.issueCount}</span>}
        {run && (
          <span className={`status status-${run.status}`}>
            {run.status === "running" && run.steps.at(-1) && isQueued(run.steps.at(-1)!) ? QUEUED : STATUS_LABEL[run.status]}
            {run.visits > 1 ? ` ×${run.visits}` : ""}
          </span>
        )}
      </div>
      <div className="node-name">{node.name || <em>unnamed</em>}</div>
      {node.kind === "agent" && <ModelLine model={d.model} />}
      <div className="node-sub" title={subtitle(d)}>
        {subtitle(d)}
      </div>
      {exits.length > 0 && (
        <div className="exits">
          {exits.map((x) => (
            <div key={x.id} className={`exit ${d.takenExits.has(`${node.id}/${x.id}`) ? "exit-taken" : ""}`}>
              <span>{x.name}</span>
              <Handle type="source" position={Position.Right} id={x.id} className="out" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function StartNodeView({ data }: NodeProps) {
  const d = data as StartNodeData;
  return (
    <div className="node start-node">
      <div className="node-name">Flow input</div>
      <div className="node-sub">{d.inputs.join(", ") || "no inputs"}</div>
      <Handle type="source" position={Position.Right} id="start" className="out" />
    </div>
  );
}

export const nodeTypes = { flow: FlowNodeView, start: StartNodeView };
