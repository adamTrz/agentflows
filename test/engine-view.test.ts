import assert from "node:assert/strict";
import test from "node:test";
import { defaultMode, rerunPick } from "../web/src/engine.ts";

const noT3 = { t3: false, t3Cli: false, agents: ["claude", "copilot"], agentsError: null };
const t3Up = { ...noT3, t3: true, t3Cli: true };
const t3Down = { ...noT3, t3Cli: true };

test("a new run starts on T3 only when its CLI answers, else the runner, else Simulate when the agent config is broken", () => {
  assert.equal(defaultMode(t3Up), "t3");
  assert.equal(defaultMode(t3Down), "runner");
  assert.equal(defaultMode(noT3), "runner");
  assert.equal(defaultMode({ ...noT3, agentsError: "agents.json is not valid JSON" }), "sim");
});

test("a rerun keeps the run's engine, agent and model while they can be picked", () => {
  const runner = { source: "runner" as const, agent: "copilot", models: { "a/x": { agent: "copilot", model: "gpt-5" }, "b/y": { agent: "copilot", model: "gpt-5" } } };
  assert.deepEqual(rerunPick(noT3, runner), { mode: "runner", agent: "copilot", model: "gpt-5" });
  assert.deepEqual(rerunPick(noT3, { ...runner, models: { "a/x": { agent: "copilot" } } }), { mode: "runner", agent: "copilot", model: "" });
  assert.deepEqual(rerunPick(noT3, { ...runner, models: { "a/x": { agent: "copilot", model: "gpt-5" }, "b/y": { agent: "copilot", model: "o4" } } }), { mode: "runner", agent: "copilot", model: "" });
  assert.deepEqual(rerunPick({ ...noT3, agents: ["claude"] }, runner), { mode: "runner", agent: "", model: "" });
  assert.deepEqual(rerunPick(noT3, { source: "runner", models: { "a/x": { agent: "claude", model: "opus" } } }), { mode: "runner", agent: "", model: "" });
  assert.deepEqual(rerunPick(t3Down, { source: "t3" }), { mode: "runner", agent: "", model: "" });
  assert.deepEqual(rerunPick(t3Up, { source: "t3" }), { mode: "t3", agent: "", model: "" });
  assert.deepEqual(rerunPick(noT3, { source: "sim" }), { mode: "sim", agent: "", model: "" });
});
