import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { insideAny, mainRepo, prOf, summarizeRun } from "../src/server/server.ts";
import { prRepoMismatch } from "../src/runs/start-run.ts";
import { aboutRun, ticketOf } from "../src/run-about.ts";
import { producedIn } from "../src/runs/produced.ts";
import { effortOf, modelName } from "../web/src/models.ts";
import { linkLabel, outputsIn, PATH, splitVerdict } from "../web/src/outputs.ts";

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
  assert.deepEqual(prOf({ pr: "https://dev.azure.com/org/p/_git/r/pullrequest/7" }, null), { number: "7", url: "https://dev.azure.com/org/p/_git/r/pullrequest/7" });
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

test("GitHub Enterprise tickets and PRs link on their own host (#154)", () => {
  for (const base of ["https://ghe.example.com/o/r", "https://acme.ghe.com/o/r"]) {
    const tracker = { kind: "github" as const, url: `${base}/` };
    for (const ticket of ["12", "#12"]) assert.deepEqual(ticketOf({ ticket }, tracker), { id: "12", url: `${base}/issues/12` }, `${base} ${ticket}`);
    assert.deepEqual(ticketOf({ ticket: `${base}/issues/12` }, tracker), { id: "12", url: `${base}/issues/12` });
  }
  const repo = mkdtempSync(join(tmpdir(), "flows-"));
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@ghe.example.com:o/r.git"]);
  assert.deepEqual(prOf({ pr: "#12" }, repo), { number: "12", url: "https://ghe.example.com/o/r/pull/12" });
  assert.match(prRepoMismatch({ pr: "https://acme.ghe.com/o/r/pull/12" }, repo) ?? "", /PR 12 is in r, but the project is flows-/);
});

test("a worktree's runs belong to its main repo", () => {
  const root = mkdtempSync(join(tmpdir(), "flows-"));
  mkdirSync(join(root, "app", ".git", "worktrees", "wt"), { recursive: true });
  mkdirSync(join(root, "wt"));
  writeFileSync(join(root, "wt", ".git"), `gitdir: ${root}/app/.git/worktrees/wt\n`);
  assert.equal(mainRepo(join(root, "wt")), join(root, "app"));
  assert.equal(mainRepo(join(root, "app")), join(root, "app"));
});

test("a GitHub Enterprise PR link is labelled by its number (#154)", () => {
  for (const base of ["https://ghe.example.com/o/r", "https://acme.ghe.com/o/r"]) assert.equal(linkLabel(`${base}/pull/7`), "Pull request #7");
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

const decide = {
  id: "decide",
  name: "Investigate and decide",
  inputs: [{ id: "project" }, { id: "ticket" }],
  nodes: [
    { id: "investigate", kind: "agent", name: "Investigate" },
    { id: "answer", kind: "human", name: "Your answer" },
    { id: "build", kind: "subflow", name: "Implement" },
    { id: "done", kind: "end", name: "Decided" },
  ],
} as Flow;
const flows = new Map([["decide", decide]]);
const NOW = Date.parse("2026-12-01T12:00:00Z");
const listed = (over: Record<string, unknown> = {}) => ({
  runId: "r1", workflow: "flow-decide", title: "Investigate and decide: ticket 42", status: "running", detail: null, result: null,
  startedAt: "2026-12-01T11:00:00Z", updatedAt: "2026-12-01T11:59:00Z", endedAt: null, ...over,
});
const summarize = (over: Record<string, unknown> = {}, ctx: Partial<Parameters<typeof summarizeRun>[1]> = {}) =>
  summarizeRun(listed(over), { source: "t3", flows, input: undefined, project: null, pr: null, ticket: null, childEnded: new Set(), now: NOW, ...ctx });

test("a run waiting on a Human step needs you, whatever its outcome label says", () => {
  const s = summarize({ status: "waiting", detail: "question answer#2" });
  assert.equal(s.needsYou, true);
  assert.equal(s.outcome, "Needs you: Your answer");
  assert.equal(summarize({ status: "running", detail: "investigate" }).needsYou, false);
});

test("a run waiting on a permission question, or with an open question in a child run, needs you (#480)", () => {
  const asking = summarize({ status: "waiting", detail: "question investigate/permission-2" });
  assert.deepEqual([asking.needsYou, asking.outcome], [true, "Needs you: Investigate asks permission"]);
  const inChild = summarize({ status: "running", detail: null }, { source: "sim", childWaiting: new Set(["r1"]) });
  assert.deepEqual([inChild.needsYou, inChild.outcome], [true, "Needs you: in a subflow"]);
  assert.equal(summarize({ status: "running", detail: "investigate" }, { childWaiting: new Set(["r1"]) }).outcome, "Needs you: in a subflow", "not the node the parent is at");
  assert.equal(summarize({ status: "paused", detail: "build" }, { childWaiting: new Set(["r1"]) }).needsYou, false, "a paused run waits on its runner, not on you");
  assert.equal(summarize({ status: "completed", result: { ending: "done" } }, { childWaiting: new Set(["r1"]) }).needsYou, false, "an ended run needs nobody");
  assert.equal(summarize({ status: "running" }, { childWaiting: new Set(["other"]) }).needsYou, false);
});

test("an ended run's outcome is its ending's name", () => {
  const s = summarize({ status: "completed", detail: "question answer", result: { ending: "done" }, endedAt: "2026-12-01T11:30:00Z" });
  assert.deepEqual([s.outcome, s.needsYou, s.endedAt], ["Decided", false, "2026-12-01T11:30:00Z"]);
  assert.equal(summarize({ status: "running", detail: "At a step no node has" }).outcome, "At a step no node has");
  assert.equal(summarize({ status: "running", detail: "investigate@0#2" }).outcome, "At: Investigate");
  assert.equal(summarize({ status: "waiting", detail: "build/start" }).outcome, "At: Implement");
});

test("a T3 run is stuck when its agent step has been quiet for 30 minutes or its child ended without it", () => {
  const quiet = { status: "waiting", detail: "investigate", updatedAt: "2026-12-01T11:29:00Z" };
  assert.equal(summarize(quiet).stuck, true);
  assert.equal(summarize({ ...quiet, updatedAt: "2026-12-01T11:31:00Z" }).stuck, false);
  assert.equal(summarize(quiet, { source: "sim" }).stuck, false);
  assert.equal(summarize({ status: "waiting", detail: "sub/start" }, { childEnded: new Set(["r1/sub/start"]) }).stuck, true);
  // A permission question left unanswered waits for a person, not on a quiet agent.
  assert.equal(summarize({ ...quiet, detail: "question investigate/permission-2" }).stuck, false);
});

test("a run's subject comes from its input, or else from its title without the flow name", () => {
  assert.equal(summarize().subject, "ticket 42");
  assert.equal(summarize({ title: "Something else" }).subject, "Something else");
  assert.equal(summarize({}, { input: { project: "/repo", ticket: "Fix the login button" } }).subject, "Fix the login button");
  const t3 = summarizeRun({ ...listed(), runId: undefined, id: "t3-run" }, { source: "t3", flows, input: undefined, project: null, pr: null, ticket: null, childEnded: new Set(), now: NOW });
  assert.equal(t3.runId, "t3-run");
});
