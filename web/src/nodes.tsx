import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { ModelSelection, NodeKind } from "../../src/model/flow.ts";
import { isQueued, QUEUED } from "../../src/model/run.ts";
import type { FlowNodeData, StartNodeData } from "./graph.ts";
import { ModelIcon } from "./modelIcons.tsx";
import { agentOf, effortOf } from "./models.ts";
import { agentModelText } from "./run-form.ts";

export const KIND_LABEL: Record<NodeKind, string> = {
  agent: "Agent",
  human: "Human",
  command: "Command",
  condition: "Condition",
  join: "Join",
  subflow: "Subflow",
  end: "End",
};

const STATUS_LABEL = { running: "Working", waiting: "Needs you", completed: "Done", failed: "Problem" } as const;

function ModelLine({ model }: { model: ModelSelection }) {
  const effort = effortOf(model);
  return (
    <div className="node-model">
      <ModelIcon model={model} />
      <span>{agentModelText(agentOf(model.instanceId), model.model)}</span>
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
      {/* The lines Auto-arrange sizes the block by (graph.ts textLinesOf): draw only these. */}
      {d.lines.map((line) =>
        line.kind === "model" ? (
          <ModelLine key="model" model={line.model} />
        ) : (
          <div key="sub" className="node-sub" title={line.text}>
            {line.text}
          </div>
        ),
      )}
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
