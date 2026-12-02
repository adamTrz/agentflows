import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { aboutRun, insideAny, ticketOf, mainRepo, producedIn, prOf, prRepoMismatch } from "../src/server/server.ts";
import { effortOf, modelName } from "../web/src/models.ts";
import { outputsIn, PATH, splitVerdict } from "../web/src/outputs.ts";

const review = { inputs: [{ id: "project" }, { id: "ticket" }, { id: "pr" }] } as Flow;

test("a run says which PR or ticket it is about", () => {
  assert.equal(aboutRun(review, { pr: "https://ghe.example.com/o/r/pull/123", ticket: "4242" }), "");
  assert.equal(aboutRun(review, { pr: "#12", ticket: "https://dev.azure.com/acme/p/_workitems/edit/42" }), "");
  assert.equal(aboutRun(review, { ticket: "4242" }), "");
  assert.deepEqual(ticketOf({ ticket: "4242" }), { id: "4242", url: null });
  const board = "https://dev.azure.com/acme/p/_boards/board/t/T/Stories?workitem=5151";
  assert.deepEqual(ticketOf({ ticket: board }), { id: "5151", url: board });
  assert.equal(ticketOf({ ticket: "Fix the login button" }), null);
  assert.deepEqual(ticketOf({ ticket: "42" }, { kind: "azure", url: "https://dev.azure.com/org/" }), { id: "42", url: "https://dev.azure.com/org/_workitems/edit/42" });
  assert.deepEqual(ticketOf({ ticket: "#42" }, { kind: "github", url: "https://github.com/o/r" }), { id: "42", url: "https://github.com/o/r/issues/42" });
  assert.deepEqual(ticketOf({ ticket: "42" }, { kind: "none", url: "" }), { id: "42", url: null });
  assert.equal(aboutRun(review, { pr: "#12" }), "");
  assert.deepEqual(prOf({ pr: "https://ghe.example.com/o/r/pull/123" }, null), { number: "123", url: "https://ghe.example.com/o/r/pull/123" });
  assert.deepEqual(prOf({ pr: "12" }, null), { number: "12", url: null });
  assert.equal(prOf({}, null), null);
  assert.equal(aboutRun(review, { ticket: "Fix the login button\nIt is grey." }), "Fix the login button");
  assert.equal(aboutRun(review, { project: "/repo" }), "local changes");
  assert.equal(aboutRun({ inputs: [{ id: "project" }] } as Flow, { project: "/repo" }), "");
});

test("a PR link from another repo than the project is refused", () => {
  const repo = mkdtempSync(join(tmpdir(), "flows-"));
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@ghe.example.com:org/app.git"]);
  assert.equal(prRepoMismatch({ pr: "https://ghe.example.com/org/app/pull/1" }, repo), null);
  assert.equal(prRepoMismatch({ pr: "124" }, repo), null);
  assert.match(prRepoMismatch({ pr: "https://ghe.example.com/org/other/pull/124" }, repo) ?? "", /PR 124 is in other, but the project is flows-/);
  assert.equal(prRepoMismatch({ pr: "https://ghe.example.com/org/other/pull/124" }, tmpdir()), null);
});

test("a worktree's runs belong to its main repo", () => {
  const root = mkdtempSync(join(tmpdir(), "flows-"));
  mkdirSync(join(root, "app", ".git", "worktrees", "wt"), { recursive: true });
  mkdirSync(join(root, "wt"));
  writeFileSync(join(root, "wt", ".git"), `gitdir: ${root}/app/.git/worktrees/wt\n`);
  assert.equal(mainRepo(join(root, "wt")), join(root, "app"));
  assert.equal(mainRepo(join(root, "app")), join(root, "app"));
});

test("output files are found in step text and kept to allowed folders", () => {
  const text = "Passed ![login](/tmp/shots/login.png) and file:///Users/a/rec.mp4, see `/repo/PLAN.md`. Not https://x.dev/a.png or /repo/.env";
  assert.deepEqual(outputsIn(text), ["/tmp/shots/login.png", "/Users/a/rec.mp4", "/repo/PLAN.md"]);
  assert.equal(insideAny("/repo/docs/a.png", ["/repo"]), true);
  assert.equal(insideAny("/repository/a.png", ["/repo"]), false);
});

test("a run's produced items: listed by the agent if they exist, files changed during the run, PRs T3 linked", () => {
  const root = mkdtempSync(join(tmpdir(), "flows-"));
  writeFileSync(join(root, "new.png"), "x");
  writeFileSync(join(root, "old.md"), "x");
  utimesSync(join(root, "old.md"), new Date("2020-01-01"), new Date("2020-01-01"));
  const steps = [
    { name: "device", result: { message: `Screens: ${root}/new.png and ${root}/old.md\nProduced: https://dev.azure.com/acme/p/_workitems/edit/7. Then the report.` } },
    { name: "report", result: { value: { message: `Produced: ${root}/new.png\nProduced: ${root}/never-saved.png` } } },
  ];
  const got = producedIn(steps, new Date(Date.now() - 60_000).toISOString(), [{ step: "pr", url: "https://h/o/r/pull/5" }]);
  assert.deepEqual(got.map((p) => [p.target, p.step]), [
    ["https://dev.azure.com/acme/p/_workitems/edit/7", "device"],
    [`${root}/new.png`, "device"],
    ["https://h/o/r/pull/5", "pr"],
  ]);
});

test("an ask's verdict is pulled out and file paths are spotted, but not URLs or prose", () => {
  const v = splitVerdict("Verdict: worth-fixing. The bug still happens.\nCause is clear.\n\nEvidence: ...");
  assert.deepEqual(v, { label: "worth-fixing", tone: "good", lead: "The bug still happens.\nCause is clear.", rest: "\n\nEvidence: ..." });
  assert.equal(splitVerdict("**Verdict:** not worth fixing.")?.tone, "bad");
  assert.equal(splitVerdict("Verdict: needs info")?.tone, "neutral");
  assert.equal(splitVerdict("No verdict here"), null);
  const paths = (s: string) => [...s.matchAll(new RegExp(PATH, "gi"))].map((m) => m[0]);
  assert.deepEqual(paths("see src/a/b.tsx:133-139, x.ts:45, /Users/me/a.png and ~/n.md"), ["src/a/b.tsx:133-139", "x.ts:45", "/Users/me/a.png", "~/n.md"]);
  assert.deepEqual(paths("https://ghe.example.com/o/r/pull/123 origin/develop and/or e.g. v1.2.3 apps/web-app"), []);
});

test("model slugs read like T3's picker", () => {
  assert.equal(modelName("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName("claude-fable-5-2"), "Fable 5.2");
  assert.equal(modelName("gpt-6.1-terra"), "GPT-6.1 Terra");
  assert.equal(modelName("gpt-6-luna"), "GPT-6 Luna");
  assert.equal(modelName("acme/Apex"), "Apex");
  assert.equal(effortOf({ instanceId: "x", model: "y", options: [{ id: "reasoning_effort", value: "high" }] }), "High");
  assert.equal(effortOf({ instanceId: "x", model: "y" }), null);
});
