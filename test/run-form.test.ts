import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { agentModelText, inputGroups, inputLabel, pickerModels, pickSummary, startAgent, stepRows, stepsUsing } from "../web/src/run-form.ts";

const load = (id: string) => JSON.parse(readFileSync(new URL(`../flows/${id}.flow.json`, import.meta.url), "utf8")) as Flow;
const library = new Map(["investigate-and-decide", "implement-chain", "two-axis-review"].map((id) => [id, load(id)]));
const flow = library.get("investigate-and-decide")!;

test("an input id reads as a label", () => {
  assert.equal(inputLabel("format"), "Format");
  assert.equal(inputLabel("base_ref"), "Base ref");
  assert.equal(inputLabel("baseRef"), "Base ref");
});

test("the inputs only a subflow reads are passed on, named by that subflow", () => {
  const groups = inputGroups(flow, library);
  assert.deepEqual(groups.own.map((i) => i.id), ["project", "ticket", "problem", "format", "out"]);
  assert.deepEqual(groups.passedOn.inputs.map((i) => i.id), ["verify", "base", "pr"]);
  assert.deepEqual(groups.passedOn.subflows, ["Implement chain"]);
  assert.ok(stepsUsing(flow.id, library, "verify").some((s) => s.startsWith("Implement chain: ")));
  // A worktree flow reads base itself, to branch its worktree, so base stays among its own inputs.
  const chain = library.get("implement-chain")!;
  assert.ok(inputGroups(chain, library).own.some((i) => i.id === "base"));
  assert.deepEqual(stepsUsing(flow.id, library, "project").slice(0, 1), ["the run's project folder"]);
});

test("an input id matches whole, not as the start of a longer one", () => {
  const f = { ...flow, id: "t", inputs: [{ id: "base" }, { id: "base-ref" }], project: "", nodes: [{ id: "a", kind: "command", name: "A", command: "echo {{input.base-ref|sh}}", exits: [] }] } as unknown as Flow;
  assert.deepEqual(stepsUsing("t", new Map([["t", f]]), "base"), []);
  assert.deepEqual(stepsUsing("t", new Map([["t", f]]), "base-ref"), ["A"]);
});

test("each agent step shows the agent and model it runs on: the flow's, or the picked agent's default", () => {
  const asSet = stepRows(flow, library, { agent: "", model: "" }, null, null);
  const spec = asSet.find((r) => r.label === "Two-axis code review: Spec review")!;
  assert.deepEqual([spec.agent, spec.model, spec.effort, spec.why, spec.mode], ["copilot", "GPT-6.1 Terra", "High", "flow", "approval-required"]);
  assert.equal(asSet.length, 12);
  assert.match(pickSummary({ agent: "", model: "" }, asSet), /^As the flow sets them · 3 models on 2 agents$/);

  const picked = stepRows(flow, library, { agent: "claude", model: "" }, null, null);
  assert.ok(picked.every((r) => r.agent === "claude" && r.model === null && r.why === "picked"));
  assert.equal(pickSummary({ agent: "claude", model: "" }, picked), "Every step on claude · claude's default model");
  assert.equal(pickSummary({ agent: "copilot", model: "gpt-6.2-sol" }, picked), "Every step on copilot · GPT-6.2 Sol");
});

test("the picker lists an agent's detected models, else the models the flow names for it", () => {
  const rows = stepRows(flow, library, { agent: "", model: "" }, null, null);
  assert.deepEqual(pickerModels("copilot", null, rows, flow, library, ""), [{ slug: "gpt-6.1-terra", name: "GPT-6.1 Terra", steps: 3 }]);
  const agents = [{ id: "copilot", instanceId: "acpRegistry_github_copilot", instanceIds: ["acpRegistry_github_copilot", "copilot"], models: ["auto", "gpt-6.2-sol", "gpt-6.1-terra"], efforts: [] }];
  assert.deepEqual(pickerModels("copilot", agents, rows, flow, library, "sol").map((m) => m.slug), ["gpt-6.2-sol"]);
  assert.equal(pickerModels("copilot", agents, rows, flow, library, "").find((m) => m.slug === "gpt-6.1-terra")?.steps, 3);
});

test("a model reads with its agent", () => {
  assert.equal(agentModelText("copilot", "claude-sonnet-5.5"), "copilot · Sonnet 5.5");
  assert.equal(agentModelText("claude", "claude-sonnet-5-5"), "claude · Sonnet 5.5");
  assert.equal(agentModelText("claude", undefined), "claude · its default model");
  assert.equal(agentModelText(null, "gpt-6.1-terra"), "GPT-6.1 Terra");
});

test("the start body carries the agent and model only for a pick on the Flows runner", () => {
  assert.deepEqual(startAgent("runner", { agent: "copilot", model: "gpt-6.2-sol" }), { agent: "copilot", model: "gpt-6.2-sol" });
  assert.deepEqual(startAgent("runner", { agent: "claude", model: "" }), { agent: "claude" });
  assert.deepEqual(startAgent("runner", { agent: "", model: "" }), {});
  assert.deepEqual(startAgent("t3", { agent: "claude", model: "claude-opus-5-5" }), {});
  assert.deepEqual(startAgent("sim", { agent: "claude", model: "" }), {});
});
