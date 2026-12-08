// The editor's model picker (#159): the models of each agent found on this machine, grouped by agent, with the fixed
// list standing in for an agent that lists no models (Copilot over ACP) or isn't found here, and for every agent until
// detection answers.
import type { AgentModels } from "../../src/server/agent-models.ts";
import { modelName } from "./models.ts";

export type ModelChoice = { label: string; value: string };
export type ModelGroup = { label: string; choices: ModelChoice[] };

/** The picker's value for a model: `<instanceId>|<model>[|<reasoning effort>]`. */
export const modelValue = (instanceId: string, model: string, effort?: string) => [instanceId, model, ...(effort ? [effort] : [])].join("|");

const FIXED: (ModelChoice & { agent: string })[] = [
  { agent: "Claude", label: "Claude Opus 5.5", value: "claudeAgent|claude-opus-5-5" },
  { agent: "Claude", label: "Claude Sonnet 5.5", value: "claudeAgent|claude-sonnet-5-5" },
  { agent: "Copilot", label: "Copilot GPT-6.1 Terra, medium effort", value: "acpRegistry_github_copilot|gpt-6.1-terra|medium" },
  { agent: "Copilot", label: "Copilot GPT-6.1 Terra, high effort", value: "acpRegistry_github_copilot|gpt-6.1-terra|high" },
  // shortcut: the Codex slug and effort values come from Codex's models.json (rust-v0.174.0), not a live codex-acp session; check them in #116.
  { agent: "Codex", label: "Codex GPT-6.2 Sol, medium effort", value: "codex|gpt-6.2-sol|medium" },
  { agent: "Codex", label: "Codex GPT-6.2 Sol, high effort", value: "codex|gpt-6.2-sol|high" },
];

const choice = ({ label, value }: ModelChoice): ModelChoice => ({ label, value });
const fixedFor = (instanceIds: string[]) => FIXED.filter((m) => instanceIds.includes(m.value.split("|")[0])).map(choice);

/** A step's picker value, under the instance id its agent is listed by, so a step that names the agent by another alias or its id still matches. */
export const pickerValue = (agents: AgentModels[] | null, instanceId: string, model: string, effort?: string) =>
  modelValue(agents?.find((a) => a.instanceIds.includes(instanceId))?.instanceId ?? instanceId, model, effort);
const agentName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

/** The picker's groups; `agents` is null until detection answers, or when it fails. */
export function modelGroups(agents: AgentModels[] | null): ModelGroup[] {
  if (!agents) {
    const names = [...new Set(FIXED.map((m) => m.agent))];
    return names.map((name) => ({ label: name, choices: FIXED.filter((m) => m.agent === name).map(choice) }));
  }
  return agents.flatMap((a): ModelGroup[] => {
    const name = agentName(a.id);
    if (a.models) {
      const choices = a.models.flatMap((model) => [
        { label: modelName(model), value: modelValue(a.instanceId, model) },
        ...a.efforts.map((effort) => ({ label: `${modelName(model)}, ${effort} effort`, value: modelValue(a.instanceId, model, effort) })),
      ]);
      return [{ label: name, choices }];
    }
    const fixed = fixedFor(a.instanceIds);
    if (!fixed.length) return [];
    // The group says why the fixed list stands in; the full problem is what `agentflows agents` prints.
    return [{ label: a.problem ? `${name} (can't run here)` : `${name} (doesn't list its models)`, choices: fixed }];
  });
}

/**
 * Puts a step's saved model that `groups` don't list among them, in its agent's group when it has one, so it stays one
 * choice among the listed models; `hint` says whose model it is and why it isn't listed.
 */
export function withSaved(groups: ModelGroup[], agents: AgentModels[] | null, value: string): { groups: ModelGroup[]; hint?: string } {
  if (!value || groups.some((g) => g.choices.some((c) => c.value === value))) return { groups };
  const [instanceId, model, effort] = value.split("|");
  const saved = { label: `${modelName(model)}${effort ? `, ${effort} effort` : ""} (saved)`, value };
  const agent = agents?.find((a) => a.instanceIds.includes(instanceId));
  const prefix = `${agent?.instanceId ?? instanceId}|`;
  const own = groups.findIndex((g) => g.choices.some((c) => c.value.startsWith(prefix)));
  const placed =
    own >= 0
      ? groups.map((g, i) => (i === own ? { ...g, choices: [saved, ...g.choices] } : g))
      : [...groups, { label: agent ? agentName(agent.id) : `Saved (${instanceId})`, choices: [saved] }];
  // Until detection answers, or when it fails, the field's hint says the fixed list stands in; this says the saved model is shown beside it.
  if (!agents) return { groups: placed, hint: `This step's model, ${model} for ${instanceId}, isn't in the fixed list, so it's shown as saved and can't be checked here.` };
  if (!agent) return { groups: placed, hint: `No agent in agents.json is named ${instanceId}, so a run can't start this step. Pick a listed model.` };
  const name = agentName(agent.id);
  if (agent.problem) return { groups: placed, hint: `${name} can't run here (${agent.problem}), so its models aren't listed.` };
  if (!agent.models) return { groups: placed, hint: `${name} doesn't list its models, so ${model} can't be checked here; a run passes it as is.` };
  if (agent.models.includes(model)) return { groups: placed, hint: `${name} doesn't offer ${effort} effort for ${model} now, so a run drops it.` };
  return { groups: placed, hint: `${name} doesn't list ${model} now, so a run would stop at this step. Pick one it lists.` };
}
