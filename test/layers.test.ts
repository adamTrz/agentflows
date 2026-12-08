import assert from "node:assert/strict";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { canSaveToProject, defaultTarget, saveNote, sourceBadge, startNote } from "../web/src/layers.ts";
import { sharedProject } from "../web/src/prefill.ts";

test("a new or project flow saves to the active project; a personal flow stays personal; a built-in becomes your own copy", () => {
  assert.equal(defaultTarget("/code/app", undefined), "project");
  assert.equal(defaultTarget("/code/app", "project"), "project");
  assert.equal(defaultTarget("/code/app", "personal"), "personal");
  assert.equal(defaultTarget("/code/app", "built-in"), "personal");
  assert.equal(defaultTarget(null, undefined), "personal");
  assert.equal(defaultTarget(null, "project"), "personal");
});

test("each source has its own badge", () => {
  assert.deepEqual(["built-in", "personal", "project"].map((s) => sourceBadge(s as any, "/code/app")?.label), ["built-in", "personal", "project"]);
  assert.match(sourceBadge("project", "/code/app")!.title, /app's \.agentflows\/flows/);
  assert.equal(sourceBadge(undefined, null), null);
});

test("saving a project flow as personal warns that the project copy stops loading there (#129)", () => {
  assert.deepEqual(saveNote("project", "personal", "/code/app"), { text: "Your personal copy takes this id, so the copy in app/.agentflows/flows stops loading: a project flow cannot replace your own.", warning: true });
  assert.equal(saveNote("project", "project", "/code/app"), null);
  assert.equal(saveNote("built-in", "personal", null)?.warning, false);
  assert.equal(saveNote("personal", "personal", "/code/app"), null);
});

test("only a new or project flow can be saved to the project: a built-in or personal id is taken (#129)", () => {
  assert.equal(canSaveToProject("/code/app", undefined), true);
  assert.equal(canSaveToProject("/code/app", "project"), true);
  assert.equal(canSaveToProject("/code/app", "built-in"), false);
  assert.equal(canSaveToProject("/code/app", "personal"), false);
  assert.equal(canSaveToProject(null, "project"), false);
});

test("the Start dialog says a project flow is the repo's code and runs commands, and says nothing for others (#129)", () => {
  assert.deepEqual(startNote("project", "/code/app"), { folder: "app/.agentflows/flows", text: "Committed in the repo, not from agentflows or your own flows. Its commands run on your machine, even in a simulated run." });
  assert.equal(startNote("built-in", "/code/app"), null);
  assert.equal(startNote("personal", "/code/app"), null);
});

test("the Start dialog fills the project input with the active project, unless the run already names one", () => {
  const flow = (inputs: string[]) => ({ inputs: inputs.map((id) => ({ id })) }) as Flow;
  assert.equal(sharedProject(flow(["project", "ticket"]), "/code/app"), "/code/app");
  assert.equal(sharedProject(flow(["ticket"]), "/code/app"), null);
  assert.equal(sharedProject(flow(["project"]), null), null);
  assert.equal(sharedProject(flow(["project"]), "/code/app", { project: "/code/other" }), null);
});
