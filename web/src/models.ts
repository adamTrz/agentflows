// `node --test` cannot import .tsx, so logic a test needs lives in plain .ts modules like this one, not in components.
import { effortOption } from "../../src/model/effort.ts";
import type { Flow, FlowNode, ModelSelection } from "../../src/model/flow.ts";

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

export const modelName = (slug: string) => {
  // Copilot lists Claude models with a dot (claude-sonnet-5.5), Claude itself with a dash (claude-sonnet-5-5).
  const claude = slug.match(/^claude-([a-z]+)-(\d+(?:[-.]\d+)?)$/);
  if (claude) return `${cap(claude[1])} ${claude[2].replace("-", ".")}`;
  const gpt = slug.match(/^gpt-([\d.]+)-([a-z]+)$/);
  if (gpt) return `GPT-${gpt[1]} ${cap(gpt[2])}`;
  return slug.split("/").pop()!;
};

/** The agent family an instance id names: claudeAgent is claude, acpRegistry_github_copilot is copilot. */
export const agentOf = (instanceId: string) =>
  instanceId.startsWith("codex") ? "codex" : instanceId.startsWith("claude") ? "claude" : instanceId.includes("copilot") ? "copilot" : null;

export const effortOf = (model: ModelSelection) => {
  const v = effortOption(model.options)?.value;
  return typeof v === "string" ? cap(v) : null;
};

/** The model an agent node runs on: its own, else its flow's; a node that continues a thread runs on the model of the node that opened it. */
export const modelOf = (flow: Flow, node: FlowNode, seen = new Set<string>()): Flow["model"] => {
  if (node.kind !== "agent") return undefined;
  const source = node.continueThreadOf && flow.nodes.find((n) => n.id === node.continueThreadOf);
  if (source && source !== node && !seen.has(source.id)) return modelOf(flow, source, seen.add(node.id));
  return node.model ?? flow.model;
};
