import assert from "node:assert/strict";
import test from "node:test";
import { blockThreadWord, hostStatus, hostTone, idHint, KIND_HINT, kindHint, retriesHint, startModes, threadWord, timeoutHint, usageNotes } from "../web/src/hostText.ts";

const noT3 = { t3: false, t3Cli: false, t3Detail: "t3 not on PATH", agents: ["claude"], agentsError: null };
const t3Up = { ...noT3, t3: true, t3Cli: true, t3Detail: "~/.t3/workflows" };
const t3Down = { ...noT3, t3Cli: true, t3Detail: "no answer" };
// Every kind there is: KIND_HINT is a Record<NodeKind, string>, so its keys can't miss one.
const KINDS = Object.keys(KIND_HINT) as (keyof typeof KIND_HINT)[];

test("hostStatus without T3 names the engine new runs start on, not T3", () => {
  assert.equal(hostStatus(noT3), "Runs use the Flows runner");
  assert.equal(hostStatus({ ...noT3, agentsError: "bad JSON" }), "Runs use the simulator");
  assert.equal(hostStatus(null), "");
});

test("hostStatus with T3 configured keeps its T3 status", () => {
  assert.equal(hostStatus(t3Up), "T3 workflows: ~/.t3/workflows");
  assert.equal(hostStatus(t3Down), "T3 not connected: no answer");
});

test("hostTone colours the status chip's dot to match hostStatus's text (#398)", () => {
  assert.equal(hostTone(noT3), "success");
  assert.equal(hostTone({ ...noT3, agentsError: "bad JSON" }), "info");
  assert.equal(hostTone(t3Up), "success");
  assert.equal(hostTone(t3Down), "warning");
  assert.equal(hostTone(null), null);
});

test("startModes without T3 offers the runner and Simulate, and no choice names T3", () => {
  const modes = startModes(noT3);
  assert.deepEqual(modes.map((m) => m.mode), ["runner", "sim"]);
  for (const m of modes) assert.doesNotMatch(`${m.label} ${m.title ?? ""}`, /T3/);
});

test("startModes with T3 configured keeps Run in T3, disabled while it does not answer", () => {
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

test("without T3 no hint, thread word or usage note names T3; with it they keep their T3 wording", () => {
  const without = [...KINDS.map((k) => kindHint(k, false)), idHint(false), timeoutHint(false), retriesHint(10), threadWord(false), ...Object.values(usageNotes(false))];
  for (const text of without) assert.doesNotMatch(text, /T3/);
  assert.equal(kindHint("agent", true), "An agent works in a T3 thread and picks an exit");
  assert.equal(threadWord(true), "thread");
  assert.equal(idHint(true), "Step name in T3; renaming rewires edges");
  assert.match(timeoutHint(true), /T3 stops at 30 minutes/);
  assert.match(usageNotes(true).about, /^T3 runs and runs on the Flows runner/);
});

test("in the run view the block's thread word follows the run's source; the editor's follows the host (#104)", () => {
  for (const t3Cli of [true, false]) {
    assert.equal(blockThreadWord(t3Cli, "t3"), "thread");
    assert.equal(blockThreadWord(t3Cli, "runner"), "session");
    assert.equal(blockThreadWord(t3Cli, "sim"), "session");
  }
  assert.equal(blockThreadWord(true), "thread");
  assert.equal(blockThreadWord(false), "session");
});

test("the T3 note says why T3 runs are missing: no database with a T3 CLI, no T3 CLI with T3 on the machine, nothing without T3", () => {
  assert.match(usageNotes(true).t3Missing, /serve can't read T3's database/);
  assert.match(usageNotes(false, true).t3Missing, /^T3 runs aren't counted: T3 is on this machine, but serve was started without AGENTFLOWS_T3_CLI\. To count them, start serve again with AGENTFLOWS_T3_CLI set/);
  for (const text of Object.values(usageNotes(false, false))) assert.doesNotMatch(text, /T3/);
  // The other notes still don't name T3 when only the note about it does.
  assert.doesNotMatch(usageNotes(false, true).about + usageNotes(false, true).empty, /T3/);
});

test("both usage notes make the same claims about how the numbers are counted", () => {
  const shared = ["subflows counted in the run that started them.", "every agent reports tokens and only Claude reports cost (the others show unknown); context size is not read yet.", "Tokens in counts every request of a turn, cached ones included."];
  for (const claim of shared) for (const t3Cli of [true, false]) assert.ok(usageNotes(t3Cli).about.toLowerCase().includes(claim.toLowerCase()), `${t3Cli ? "T3" : "no-T3"} note lacks: ${claim}`);
  assert.ok(usageNotes(true).empty.endsWith("runs on the Flows runner with real agents.") && usageNotes(false).empty.endsWith("runs on the Flows runner with real agents."));
});
