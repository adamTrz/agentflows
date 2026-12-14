// `agentflows flows [--json]` (#396): the flows a start can name here, with what an agent needs to pick one and fill
// its inputs: id, name, where it comes from, description and inputs. The hand-off skill reads the --json form. It
// reads the library and its structural readiness (as `check` shows it) only: no agent, no T3 model list, no server.
import type { Library } from "./compiler/compile.ts";
import type { FlowInput, FlowSource } from "./model/flow.ts";
import { takesBrief } from "./model/brief.ts";
import { checkReadiness } from "./model/validate.ts";

export type ListedFlow = {
  id: string;
  name: string;
  version: number;
  source: FlowSource;
  description: string;
  inputs: { id: string; description: string; required: boolean; default?: string }[];
  /** False when `check` would print NOT READY for its structure; a start refuses it. Agents and models are not checked. */
  ready: boolean;
  /** False for a flow with an input named message: the brief fills that slot, so `start --brief` refuses it. */
  takesBrief: boolean;
};

const input = (i: FlowInput): ListedFlow["inputs"][number] => ({
  id: i.id,
  description: i.description ?? "",
  required: i.required === true,
  ...(i.default !== undefined ? { default: i.default } : {}),
});

/** The library's loaded flows, sorted by id (code units, the same on every machine). A flow that failed to load is left out; `check` lists it with why. */
export function listFlows(lib: Library): ListedFlow[] {
  return [...lib.values()]
    .map((f) => ({
      id: f.id,
      name: f.name,
      version: f.version,
      source: lib.sourceOf(f.id) ?? "built-in",
      description: f.description ?? "",
      inputs: f.inputs.map(input),
      ready: checkReadiness(f, lib).length === 0,
      takesBrief: takesBrief(f.inputs),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The human form: one block per flow, its inputs indented below it. */
export function flowsText(flows: ListedFlow[]): string {
  if (!flows.length) return "No flows here. Run  agentflows check  to see any that failed to load.";
  return flows
    .map((f) => {
      const head = `${f.id} v${f.version} (${f.source})  ${f.name}${f.ready ? "" : "  [not ready: see agentflows check]"}${f.takesBrief ? "" : "  [takes no brief: has an input named message]"}`;
      const lines = [head];
      if (f.description) lines.push(`  ${f.description}`);
      for (const i of f.inputs) {
        const how = i.required ? "required" : i.default !== undefined ? `default ${JSON.stringify(i.default)}` : "optional";
        lines.push(`  --input ${i.id}=...  (${how})${i.description ? `  ${i.description}` : ""}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}
