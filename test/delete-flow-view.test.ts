// The flow list's and the editor's delete action and its confirmation (#393).
import assert from "node:assert/strict";
import test from "node:test";
import { deleteDialog, deleteLabel, type DeleteCheck } from "../web/src/delete-flow.ts";

const check = (over: Partial<DeleteCheck> = {}): DeleteCheck => ({ id: "scratch", name: "Scratch", source: "personal", file: "/data/flows/scratch.flow.json", action: "delete", usedBy: [], openRuns: [], ...over });

test("a built-in flow offers no delete; a personal copy of a built-in goes back to it; other flows delete", () => {
  assert.equal(deleteLabel("built-in", false), null);
  assert.equal(deleteLabel(undefined, false), null);
  assert.equal(deleteLabel("personal", true), "Go back to the built-in…");
  assert.equal(deleteLabel("personal", false), "Delete…");
  assert.equal(deleteLabel("project", false), "Delete…");
});

test("the confirmation names the flow and where it is removed from, and its button says what it does", () => {
  assert.deepEqual(deleteDialog(check()), { title: "Delete Scratch?", text: "This removes Scratch from your flows. It can't be undone in Flows.", warning: null, refusal: null, confirm: "Delete" });
  assert.match(deleteDialog(check({ source: "project" })).text, /from the project's \.agentflows\/flows/);
  const revert = deleteDialog(check({ action: "revert", name: "PR review" }));
  assert.deepEqual([revert.title, revert.confirm], ["Go back to the built-in PR review?", "Go back to the built-in"]);
  assert.match(revert.text, /removes your copy of PR review .* the built-in flow takes its place/);
});

test("the confirmation warns about the flows that use it as a subflow, and says why open runs refuse it", () => {
  assert.equal(deleteDialog(check({ usedBy: [{ id: "outer", name: "Outer" }] })).warning, "Outer uses this flow as a subflow, and won't be ready to run without it.");
  assert.match(deleteDialog(check({ usedBy: [{ id: "a", name: "A" }, { id: "b", name: "B" }] })).warning!, /^A, B use this flow/);
  assert.equal(deleteDialog(check({ openRuns: [{ runId: "r1", flowId: "scratch", title: "Fix login" }] })).refusal, 'An open run uses this flow: "Fix login". Wait for it to end, or cancel it, first.');
  const two = [{ runId: "r1", flowId: "scratch", title: "A" }, { runId: "r2", flowId: "outer", title: "B" }];
  assert.match(deleteDialog(check({ openRuns: two })).refusal!, /^2 open runs use this flow: "A", "B"\. Wait for them/);
});
