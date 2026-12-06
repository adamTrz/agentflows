import assert from "node:assert/strict";
import test from "node:test";
import { hostStatus, idHint, kindHint, startModes, timeoutHint, usageNotes } from "../web/src/hostText.ts";

const noT3 = { t3: false, t3Cli: false, t3Detail: "t3 not on PATH", agents: ["claude"], agentsError: null };
const t3Up = { ...noT3, t3: true, t3Cli: true, t3Detail: "~/.t3/workflows" };
const t3Down = { ...noT3, t3Cli: true, t3Detail: "no answer" };
const KINDS = ["agent", "human", "command", "condition", "join", "subflow", "end"] as const;

test("without T3 the header names the engine runs use, not T3", () => {
  assert.equal(hostStatus(noT3), "Runs use the Flows runner");
  assert.equal(hostStatus({ ...noT3, agentsError: "bad JSON" }), "Runs are simulated: the agent config does not load");
  assert.equal(hostStatus(null), "");
});

test("with T3 configured the header keeps its T3 status", () => {
  assert.equal(hostStatus(t3Up), "T3 workflows: ~/.t3/workflows");
  assert.equal(hostStatus(t3Down), "T3 not connected: no answer");
});

test("without T3 the Start dialog offers the runner and Simulate, and no choice names T3", () => {
  const modes = startModes(noT3);
  assert.deepEqual(modes.map((m) => m.mode), ["runner", "sim"]);
  for (const m of modes) assert.doesNotMatch(`${m.label} ${m.title ?? ""}`, /T3/);
});

test("with T3 configured the Start dialog keeps Run in T3, disabled while it does not answer", () => {
  assert.deepEqual(
    startModes(t3Up).map((m) => [m.mode, m.label, m.title, m.disabled]),
    [
      ["t3", "Run in T3", "~/.t3/workflows", false],
      ["runner", "Run on the Flows runner", "Real agents over ACP, without T3", false],
      ["sim", "Simulate (scripted agents, real commands)", undefined, false],
    ],
  );
  assert.deepEqual(startModes(t3Down)[0], { mode: "t3", label: "Run in T3 (not connected)", title: "no answer", disabled: true });
});

test("without T3 no hint or usage note names T3; with it they keep their T3 wording", () => {
  const without = [...KINDS.map((k) => kindHint(k, false)), idHint(false), timeoutHint(false), ...Object.values(usageNotes(false))];
  for (const text of without) assert.doesNotMatch(text, /T3/);
  assert.equal(kindHint("agent", true), "An agent works in a T3 thread and picks an exit");
  assert.equal(idHint(true), "Step name in T3; renaming rewires edges");
  assert.match(timeoutHint(true), /T3 stops at 30 minutes/);
  assert.match(usageNotes(true).about, /^T3 runs and runs on the Flows runner/);
});
