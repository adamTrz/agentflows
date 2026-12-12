// The flow list's and the editor's delete action and its confirmation (#393).
import assert from "node:assert/strict";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { openRunsRefusal } from "../src/model/delete-flow.ts";
import type { FlowLibrary } from "../web/src/api.ts";
import { deleteDialog, deleteLabel, withSaved, type DeleteCheck } from "../web/src/delete-flow.ts";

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
  const one = check({ openRuns: [{ runId: "r1", flowId: "scratch", title: "Fix login" }] });
  assert.equal(deleteDialog(one).refusal, 'Scratch is used by an open run: "Fix login" (r1). Wait for it to end, or cancel it, then delete the flow.');
  const two = check({ openRuns: [{ runId: "r1", flowId: "scratch", title: "A" }, { runId: "r2", flowId: "outer", title: "B" }] });
  assert.match(deleteDialog(two).refusal!, /^Scratch is used by 2 open runs: "A" \(r1\), "B" \(r2\)\. Wait for them/);
  // One sentence for serve's 409 and the dialog.
  assert.equal(deleteDialog(two).refusal, openRunsRefusal(two));
  assert.equal(openRunsRefusal(check()), null);
});

test("a save that makes a personal copy of a built-in flow turns the editor's delete into a go-back at once", () => {
  const builtIn = { id: "pr-review", name: "PR review" } as Flow;
  const lib: FlowLibrary = { flows: [builtIn], sources: { "pr-review": "built-in" }, invalid: [], overridesBuiltIn: [] };
  const copied = withSaved(lib, { ...builtIn, name: "Mine" } as Flow, "personal", true);
  assert.deepEqual([copied.sources["pr-review"], copied.overridesBuiltIn, copied.flows.map((f) => f.name)], ["personal", ["pr-review"], ["Mine"]]);
  assert.equal(deleteLabel(copied.sources["pr-review"], copied.overridesBuiltIn.includes("pr-review")), "Go back to the built-in…");
  // Saved again, it stays one copy; a new flow is added and is no copy.
  assert.deepEqual(withSaved(copied, builtIn, "personal", true).overridesBuiltIn, ["pr-review"]);
  const added = withSaved(copied, { id: "new-one", name: "New" } as Flow, "project", false);
  assert.deepEqual([added.flows.length, added.overridesBuiltIn, added.sources["new-one"]], [2, ["pr-review"], "project"]);
});
