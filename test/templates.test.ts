import assert from "node:assert/strict";
import test from "node:test";
import type { Flow, FlowNode } from "../src/model/flow.ts";
import { insert, keyAction, matching, openPlaceholder, pickAt, suggestionsFor, upstreamOf } from "../web/src/templates.ts";

const cmd = (id: string): FlowNode => ({ id, kind: "command", name: `Step ${id}`, command: "true", position: { x: 0, y: 0 } });
// plan -> review(human) -> build -> check, check fails back to build; side runs in parallel to review and never reaches build.
const flow = (): Flow => ({
  format: "agentflows/v1",
  id: "f",
  name: "F",
  version: 1,
  inputs: [{ id: "topic", description: "What to work on" }, { id: "repo" }, { id: "bad.id" }],
  start: ["plan"],
  nodes: [
    cmd("plan"),
    { id: "review", kind: "human", name: "Review", title: "OK?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }], position: { x: 0, y: 0 } },
    cmd("build"),
    cmd("check"),
    cmd("side"),
    { id: "done", kind: "end", name: "Done", position: { x: 0, y: 0 } },
  ],
  edges: [
    { from: "plan", exit: "pass", to: "review" },
    { from: "plan", exit: "pass", to: "side" },
    { from: "review", exit: "yes", to: "build" },
    { from: "build", exit: "pass", to: "check" },
    { from: "check", exit: "fail", to: "build" },
    { from: "check", exit: "pass", to: "done" },
  ],
});

test("upstreamOf lists the steps before a node, nearest first, and a loop through it counts", () => {
  assert.deepEqual(upstreamOf(flow(), "plan"), []);
  assert.deepEqual(upstreamOf(flow(), "review"), ["plan"]);
  assert.deepEqual(upstreamOf(flow(), "build"), ["review", "check", "plan", "build"]);
  assert.deepEqual(upstreamOf(flow(), "side"), ["plan"]);
});

test("suggestionsFor offers the message, the inputs and only upstream steps' fields", () => {
  const paths = suggestionsFor(flow(), "review").map((s) => s.path);
  assert.deepEqual(paths, ["message", "input.topic", "input.repo", "nodes.plan.message", "nodes.plan.exit"]);
  const forSide = suggestionsFor(flow(), "side").map((s) => s.path);
  assert.ok(!forSide.some((p) => p.startsWith("nodes.review") || p.startsWith("nodes.build")), "a parallel branch is not upstream");
});

test("suggestionsFor skips ids the runtime cannot substitute and gives a human step its reason", () => {
  const all = suggestionsFor(flow(), "build");
  assert.ok(!all.some((s) => s.path.includes("bad")), "an input id with a dot is never substituted");
  assert.ok(all.some((s) => s.path === "nodes.review.reason"));
  assert.ok(!all.some((s) => s.path === "nodes.plan.reason"), "only a human step answers with a reason");
  assert.equal(all.find((s) => s.path === "input.topic")?.detail, "What to work on");
  assert.equal(all.find((s) => s.path === "nodes.review.exit")?.detail, "Review: the exit it took");
  assert.equal(all.find((s) => s.path === "nodes.build.message")?.detail, "Step build: its message (from its previous visit)", "a step on a loop through itself");
});

test("openPlaceholder finds an unclosed {{ before the caret", () => {
  assert.deepEqual(openPlaceholder("Fix {{", 6), { from: 4, query: "" });
  assert.deepEqual(openPlaceholder("Fix {{ nodes.pl", 15), { from: 4, query: "nodes.pl" });
  assert.equal(openPlaceholder("Fix {{input.topic}} now", 23), null, "a closed placeholder is done");
  assert.equal(openPlaceholder("Fix it", 6), null);
  assert.equal(openPlaceholder("{{ two words", 12), null);
});

test("matching puts prefix matches first, then other matches on the path or detail", () => {
  const all = suggestionsFor(flow(), "build");
  assert.deepEqual(
    matching(all, "nodes.re").map((s) => s.path),
    ["nodes.review.message", "nodes.review.exit", "nodes.review.reason"],
  );
  assert.deepEqual(matching(all, "topic").map((s) => s.path), ["input.topic"]);
  assert.equal(matching(all, "").length, all.length);
  assert.deepEqual(matching(all, "work on").map((s) => s.path), ["input.topic"], "the detail matches too");
});

test("insert puts the full placeholder in and moves the caret after it", () => {
  assert.deepEqual(insert("Fix {{nod and go", { from: 4, caret: 9 }, "nodes.plan.message"), { text: "Fix {{nodes.plan.message}} and go", caret: 26 });
  assert.deepEqual(insert("echo {{", { from: 5, caret: 7 }, "input.topic", "sh"), { text: "echo {{input.topic|sh}}", caret: 23 });
  assert.deepEqual(insert("{{", { from: 0, caret: 2 }, "input.repo", "raw"), { text: "{{input.repo|raw}}", caret: 18 });
});

test("insert takes over a }} already after the caret", () => {
  assert.deepEqual(insert("Fix {{}} now", { from: 4, caret: 6 }, "message"), { text: "Fix {{message}} now", caret: 15 });
  assert.deepEqual(insert("Fix {{inp}} now", { from: 4, caret: 9 }, "input.topic"), { text: "Fix {{input.topic}} now", caret: 19 });
});

test("keyAction picks with Enter or Tab only once a query is typed or the arrows moved", () => {
  const tab = { key: "Tab", shiftKey: false };
  const shiftTab = { key: "Tab", shiftKey: true };
  const enter = { key: "Enter", shiftKey: false };
  const bare = { query: "", shown: 5, moved: false };
  // `cd {{` then Tab or Enter: nothing chosen yet, so both keys are the field's.
  assert.equal(keyAction(tab, bare), "none");
  assert.equal(keyAction(enter, bare), "none");
  assert.equal(keyAction(shiftTab, bare), "none");
  // A typed query or an arrow move makes a choice, and both keys pick it.
  assert.equal(keyAction(tab, { query: "mes", shown: 1, moved: false }), "pick");
  assert.equal(keyAction(enter, { query: "mes", shown: 1, moved: false }), "pick");
  assert.equal(keyAction(tab, { ...bare, moved: true }), "pick");
  assert.equal(keyAction(enter, { ...bare, moved: true }), "pick");
  assert.equal(keyAction(shiftTab, { query: "mes", shown: 1, moved: true }), "none");
  assert.equal(keyAction({ key: "Enter", shiftKey: true }, { query: "mes", shown: 1, moved: true }), "none");
  // No list shown (closed with Esc, or nothing matches): every key is the field's.
  assert.equal(keyAction(tab, { query: "mes", shown: 0, moved: true }), "none");
  assert.equal(keyAction(enter, { query: "mes", shown: 0, moved: true }), "none");
  assert.equal(keyAction({ key: "Escape", shiftKey: false }, bare), "close");
  assert.equal(keyAction({ key: "ArrowDown", shiftKey: false }, bare), "next");
  assert.equal(keyAction({ key: "ArrowUp", shiftKey: false }, bare), "previous");
});

test("pickAt reads the open placeholder from the text it edits", () => {
  // The caret is still in the `{{`: the pick replaces just the typed query.
  assert.deepEqual(pickAt("See {{mes\nmore", { start: 9, end: 9 }, "message"), { text: "See {{message}}\nmore", caret: 15 });
  // The caret moved to a later line (PageDown) since the list opened: no placeholder is open there, so nothing is spliced.
  assert.equal(pickAt("See {{\nline two\nline three", { start: 24, end: 24 }, "message"), null);
  // Text is selected: no pick.
  assert.equal(pickAt("See {{mes", { start: 6, end: 9 }, "message"), null);
});
