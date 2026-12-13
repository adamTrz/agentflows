// The run view's "Continue in <App>" dialog (#303): which app it preselects and which runs offer it.
import assert from "node:assert/strict";
import test from "node:test";
import { canHandOff, preselect } from "../web/src/handoff.ts";
import { preferredTargets, resumeCommand } from "../src/model/brief.ts";

const all = [
  { target: "t3" as const, available: true },
  { target: "claude" as const, available: true },
  { target: "copilot" as const, available: true },
];
const without = (gone: string) => all.map((t) => (t.target === gone ? { ...t, available: false } : t));

test("the dialog preselects the app the run was started from, so a T3-engine run gets T3 and a Copilot start gets Copilot", () => {
  assert.equal(preselect(all, ["t3"], "claude"), "t3");
  assert.equal(preselect(all, ["copilot"], "claude"), "copilot");
});

test("a run whose brief named an origin preselects that app first, ahead of the app it was started from (#397)", () => {
  assert.equal(preselect(all, preferredTargets({ app: "claude-code", sessionId: "s-1" }, "copilot"), "t3"), "claude");
  assert.equal(preselect(all, preferredTargets({ app: "claude-desktop" }, "t3"), null), "claude");
  assert.equal(preselect(all, preferredTargets({ app: "copilot-cli" }, "t3"), "claude"), "copilot");
  assert.equal(preselect(all, preferredTargets({ app: "copilot-app" }, null), "claude"), "copilot");
  // The origin's app unavailable: the app it was started from, then the one used last.
  assert.equal(preselect(without("claude"), preferredTargets({ app: "claude-code" }, "t3"), "copilot"), "t3");
  assert.equal(preselect(without("claude"), preferredTargets({ app: "claude-code" }, null), "copilot"), "copilot");
  assert.equal(preselect(all, preferredTargets(null, "copilot"), "claude"), "copilot");
});

test("an origin's session id gives that app's resume command; no id, a desktop app or an id that isn't a plain token gives none (#397)", () => {
  assert.equal(resumeCommand({ app: "claude-code", sessionId: "4f1c-9a.b:2_x" }), "claude --resume 4f1c-9a.b:2_x");
  assert.equal(resumeCommand({ app: "copilot-cli", sessionId: "s-1" }), "copilot --resume s-1");
  assert.equal(resumeCommand({ app: "claude-code" }), null);
  assert.equal(resumeCommand({ app: "claude-desktop", sessionId: "s-1" }), null);
  assert.equal(resumeCommand({ app: "copilot-app", sessionId: "s-1" }), null);
  assert.equal(resumeCommand(null), null);
  // Ids that would run something, read as an option, or hide text are never put in a command.
  for (const sessionId of ["s-1; rm -rf ~", "--dangerous", "$(id)", "a b", "s\u202e1", "s'1", "s\n1"]) assert.equal(resumeCommand({ app: "claude-code", sessionId }), null, sessionId);
});

test("a browser or CLI start preselects the app used last, else the first available one", () => {
  assert.equal(preselect(all, [null], "claude"), "claude");
  assert.equal(preselect(all, [null], null), "t3");
  assert.equal(preselect(without("t3"), [null], undefined), "claude");
});

test("an app that isn't available here is never preselected, and with none available nothing is", () => {
  assert.equal(preselect(without("copilot"), ["copilot"], "claude"), "claude");
  assert.equal(preselect(without("claude"), [null], "claude"), "t3");
  assert.equal(preselect(all.map((t) => ({ ...t, available: false })), ["t3"], "t3"), null);
});

test("only a top-level run that completed at an ending offers Continue in <App>", () => {
  const run = (over: object) => ({ run: { parentRunId: null, status: "completed", result: { ending: "planned" }, ...over } }) as Parameters<typeof canHandOff>[0];
  assert.equal(canHandOff(run({})), true);
  assert.equal(canHandOff(run({ parentRunId: "run-1" })), false);
  assert.equal(canHandOff(run({ status: "stopped" })), false);
  assert.equal(canHandOff(run({ status: "cancelled" })), false);
  assert.equal(canHandOff(run({ result: null })), false);
});
