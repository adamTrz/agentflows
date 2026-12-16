import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RunDetail, RunStep } from "../src/model/run.ts";
import { NO_SCRUB } from "../src/report.ts";
import { readRunFacts, runFacts, scrubber, type JournalEvent } from "../src/runs/run-facts.ts";

// Sim runs recorded by test/fixtures/run-facts/record.ts.
const runs = join(new URL(".", import.meta.url).pathname, "fixtures", "run-facts", "runs");
const facts = (id: string) => readRunFacts(join(runs, id))!;
const detailOf = (id: string): RunDetail => JSON.parse(readFileSync(join(runs, id, "run.json"), "utf8"));
const journalOf = (id: string): JournalEvent[] => readFileSync(join(runs, id, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
/** Events in time order, as the runner appends them. */
const inOrder = (events: JournalEvent[]) => events.sort((a, b) => a.at.localeCompare(b.at));
const spent = (detail: RunDetail, name: string) => {
  const s = detail.steps.find((x) => x.name === name)!;
  return Date.parse(s.endedAt!) - Date.parse(s.startedAt);
};

test("a finished run's facts: its ending, loop visits, the reject with its reason, a correction prompt and a failed attempt retried", () => {
  const f = facts("finished");
  assert.equal(f.status, "completed");
  assert.deepEqual(f.ending, { kind: "end", node: "shipped" });
  assert.deepEqual(f.visits, [
    { node: "draft", count: 2, steps: ["draft", "draft#2"] },
    { node: "review", count: 2, steps: ["review", "review#2"] },
    { node: "build", count: 1, steps: ["build"] },
    { node: "shipped", count: 1, steps: ["shipped"] },
  ]);
  assert.deepEqual(f.rejects, [{ step: "review", choice: "reject", reason: "It misses the empty-string case." }]);
  assert.deepEqual(f.corrections, [{ step: "draft#2", count: 1 }]);
  assert.deepEqual(f.failedAttempts, [{ step: "build", attempt: 1, error: "the agent's turn was cut short: refusal" }]);
  const build = f.steps.find((s) => s.step === "build")!;
  assert.deepEqual({ attempts: build.attempts, status: build.status, exit: build.exit }, { attempts: 2, status: "completed", exit: "done" });
  // The End step's result is the End message, the last agent's text: not an exit, and not in the facts.
  assert.equal(f.steps.find((s) => s.step === "shipped")?.exit, null);
  assert.doesNotMatch(JSON.stringify(f), /Built\./);
  // Sim agents report no tokens and no model.
  assert.equal(f.tokens, null);
  assert.deepEqual(f.models, []);
});

test("a finished run's time: the person's on its Human steps, the agents' on its agent steps, every attempt counted", () => {
  const f = facts("finished");
  const d = detailOf("finished");
  assert.equal(f.time.personMs, spent(d, "review") + spent(d, "review#2"));
  assert.equal(f.time.agentMs, spent(d, "draft") + spent(d, "draft#2") + spent(d, "build") + spent(d, "build/attempt-2"));
  assert.equal(f.time.queuedMs, 0);
  assert.equal(f.durationMs, Date.parse(d.run.endedAt!) - Date.parse(d.run.startedAt));
  assert.deepEqual(
    f.steps.map((s) => [s.step, s.node, s.visit, s.kind]),
    [["draft", "draft", 1, "agent"], ["review", "review", 1, "ask"], ["draft#2", "draft", 2, "agent"], ["review#2", "review", 2, "ask"], ["build", "build", 1, "agent"], ["shipped", "shipped", 1, "step"]],
  );
});

test("a cancelled run ends cancelled in the step it was waiting in, which doesn't count as a failed attempt", () => {
  const f = facts("cancelled");
  assert.deepEqual(f.ending, { kind: "cancelled", step: "review", reason: "cancelled from the terminal" });
  assert.deepEqual(f.failedAttempts, []);
  assert.deepEqual(f.rejects, []);
  // The question was open until the cancel: the person's time runs to it.
  assert.equal(f.time.personMs, spent(detailOf("cancelled"), "review"));
});

test("a run that failed ends failed in the step whose every attempt failed, with the error", () => {
  const f = facts("failed");
  assert.deepEqual(f.ending, { kind: "failed", status: "paused", step: "build", error: "timed out after 30 minutes" });
  assert.deepEqual(f.failedAttempts, [
    { step: "build", attempt: 1, error: "timed out after 30 minutes" },
    { step: "build/attempt-2", attempt: 2, error: "timed out after 30 minutes" },
  ]);
  assert.equal(f.steps.find((s) => s.step === "build")?.status, "failed");
});

test("what a real-agent run adds: tokens and the model per attempt, queue time, and permission questions with who answered", () => {
  // The finished sim run, with what the runner journals for real agents put on its build step.
  const d = detailOf("finished");
  const step = (name: string) => d.steps.find((s) => s.name === name)!;
  const at = (name: string, plus: number) => new Date(Date.parse(step(name).startedAt) + plus).toISOString();
  step("build").usage = { inputTokens: 100, outputTokens: 10, totalTokens: 1100, cost: { amount: 0.5, currency: "USD" } };
  step("build/attempt-2").usage = { inputTokens: 200, outputTokens: 20, totalTokens: 2200, cost: { amount: 1, currency: "USD" } };
  step("build/attempt-2").ran = {
    agent: "claude",
    requested: "opus",
    via: "model",
    reported: "claude-opus-5-5",
    substitution: { from: "opus", to: "sonnet" },
    options: [{ id: "effort", value: "high" }],
    dropped: [{ id: "thinking", value: "on", why: "the agent offers no thinking option" }],
  };
  // The question as the runner asks it: the agent's tool call in the title, a command and a path of the machine in it.
  const asked = { title: "Run rm -rf /Users/someone/project/build", text: "{\"command\": \"rm -rf build\"}", toolKind: "execute" };
  const question = {
    ...step("build/attempt-2"),
    name: "build/attempt-2/permission-1",
    kind: "ask" as const,
    startedAt: at("build/attempt-2", 5),
    endedAt: at("build/attempt-2", 25),
    request: { title: `build/attempt-2 asks permission: ${asked.title}`, choices: ["approve", "deny"], data: { message: asked.text } },
    result: { choice: "deny" },
    usage: undefined,
    ran: undefined,
  };
  d.steps.push(question);
  const transcripts = {
    "build/attempt-2": [
      { kind: "session", sessionId: "s1" },
      { kind: "prompt", text: "Build it." },
      { kind: "permission_answered", title: "Read /Users/someone/project/src", text: "", toolKind: "read", allowed: true, by: "auto" },
      { kind: "permission_answered", ...asked, allowed: false, by: "person" },
      // The runner answers a call to its own tools itself; that call names no tool kind.
      { kind: "permission_answered", title: "agentflows: submit", text: "", allowed: true, by: "runner" },
      // A runner restart resumes the session; its first prompt is the resume prompt, not a correction.
      { kind: "session", sessionId: "s1", resumed: true },
      { kind: "prompt", text: "Your session was interrupted" },
    ].map((l) => JSON.stringify(l)).join("\n"),
  };
  // build waited 12ms for an agent slot: later events move 12ms on, as they would have.
  const slotAt = journalOf("finished").find((e) => e.step === "build" && e.event === "step_updated" && typeof e.set?.detail === "string")!.at;
  const later = (e: JournalEvent) => (e.at >= slotAt ? { ...e, at: new Date(Date.parse(e.at) + 12).toISOString() } : e);
  const journal = inOrder([
    ...[...journalOf("finished"), { at: question.startedAt, event: "step_started", step: question.name }, { at: question.endedAt, event: "step_completed", step: question.name }].map(later),
    { at: slotAt, event: "step_queued", step: "build", set: { detail: "Queued" } },
  ]);
  const f = runFacts(d, transcripts, journal);
  const build = f.steps.find((s) => s.step === "build")!;
  assert.deepEqual(build.tokens, { input: 300, output: 30, total: 3300, cost: { amount: 1.5, currency: "USD" } });
  // The draft steps reported no usage, so the run's tokens are build's and its cost is left out.
  assert.deepEqual(f.tokens, { ...build.tokens, cost: null });
  assert.deepEqual(f.models, [
    {
      step: "build/attempt-2",
      agent: "claude",
      requested: "opus",
      reported: "claude-opus-5-5",
      substitution: { from: "opus", to: "sonnet" },
      options: [{ id: "effort", value: "high" }],
      dropped: [{ id: "thinking", value: "on", why: "the agent offers no thinking option" }],
    },
  ]);
  assert.equal(build.queuedMs, 12);
  assert.equal(build.personMs, 20);
  assert.equal(build.workMs, spent(d, "build") + spent(d, "build/attempt-2") - 20);
  assert.equal(build.corrections, 0);
  // The tool kind only: the call's title and input carry the agent's command and the machine's paths.
  assert.deepEqual(build.permissions, [
    { step: "build/attempt-2/permission-1", tool: "execute", allowed: false, by: "person", waitedMs: 20 },
    { step: "build/attempt-2", tool: "read", allowed: true, by: "auto", waitedMs: null },
    { step: "build/attempt-2", tool: null, allowed: true, by: "runner", waitedMs: null },
  ]);
  assert.doesNotMatch(JSON.stringify(f), /\/Users\/|rm -rf/);
  // A denied permission is a permission fact, not a reject: a flow's own choice may be called deny too.
  assert.deepEqual(f.rejects, [{ step: "review", choice: "reject", reason: "It misses the empty-string case." }]);
  assert.equal(f.steps.some((s) => s.step.includes("permission")), false, "a permission question belongs to its step, not a visit of its own");
});

test("a run's cost is left out when an agent step reported none, or no usage at all, rather than shown short", () => {
  const d = detailOf("finished");
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2, cost: { amount: 1, currency: "USD" } };
  for (const s of d.steps) if (s.kind === "agent") s.usage = usage;
  assert.deepEqual(runFacts(d).tokens, { input: 4, output: 4, total: 8, cost: { amount: 4, currency: "USD" } });
  d.steps.find((s) => s.name === "draft#2")!.usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  assert.deepEqual(runFacts(d).tokens, { input: 4, output: 4, total: 8, cost: null });
  delete d.steps.find((s) => s.name === "draft#2")!.usage;
  assert.deepEqual(runFacts(d).tokens, { input: 3, output: 3, total: 6, cost: null });
});

test("an open run's ending is open, and its running step's time runs to the run's last update", () => {
  const d = detailOf("cancelled");
  const review = d.steps.find((s) => s.name === "review")!;
  Object.assign(review, { status: "running", detail: null, endedAt: null });
  Object.assign(d.run, { status: "waiting", detail: "question review", endedAt: null });
  const f = runFacts(d);
  assert.deepEqual(f.ending, { kind: "open", status: "waiting" });
  assert.equal(f.steps.find((s) => s.step === "review")?.personMs, Date.parse(d.run.updatedAt) - Date.parse(review.startedAt));
});

test("time the runner was down doesn't count: a step's time stops at the last event before the resume", () => {
  const d = detailOf("finished");
  const plus = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
  // The runner died during draft#2 and was resumed four hours later; the step started again and finished.
  const journal = journalOf("finished");
  const i = journal.findIndex((e) => e.event === "step_completed" && e.step === "draft#2");
  const completed = journal[i];
  const lastBefore = journal[i - 1].at;
  const resumedAt = plus(lastBefore, 4);
  const later = journal.slice(i).map((e) => ({ ...e, at: plus(e.at, 4) }));
  const withRestart = [...journal.slice(0, i), { at: resumedAt, event: "run_resumed" }, { at: resumedAt, event: "step_started", step: "draft#2" }, ...later];
  const step = d.steps.find((s) => s.name === "draft#2")!;
  step.endedAt = plus(completed.at, 4);
  const f = runFacts(d, {}, withRestart);
  const draft2 = f.steps.find((s) => s.step === "draft#2")!;
  assert.equal(draft2.workMs, Date.parse(lastBefore) - Date.parse(step.startedAt) + (Date.parse(completed.at) - Date.parse(journal[i - 1].at)));
  assert.ok(draft2.workMs < 3_600_000);
  // Without the journal, startedAt to endedAt spans the outage.
  assert.ok(runFacts(d).steps.find((s) => s.step === "draft#2")!.workMs > 4 * 3_600_000 - 1);
});

test("a step still waiting for an agent slot counts as queued, not as agent time", () => {
  const d = detailOf("cancelled");
  Object.assign(d.run, { status: "running", detail: null, endedAt: null, updatedAt: "2026-12-15T10:20:00.000Z" });
  d.steps.push({ name: "build", kind: "agent", status: "running", attempts: 1, detail: "Queued", threadId: null, result: null, startedAt: "2026-12-15T10:00:00.000Z", endedAt: null });
  const journal = [{ at: "2026-12-15T10:00:00.000Z", event: "step_started", step: "build" }, { at: "2026-12-15T10:00:00.000Z", event: "step_queued", step: "build", set: { detail: "Queued" } }];
  const build = runFacts(d, {}, journal).steps.find((s) => s.step === "build")!;
  assert.deepEqual({ queuedMs: build.queuedMs, workMs: build.workMs }, { queuedMs: 20 * 60_000, workMs: 0 });
});

test("a run cancelled during a retry ends cancelled in that step, though an earlier attempt failed", () => {
  const d = detailOf("failed");
  Object.assign(d.run, { status: "cancelled", detail: "cancelled from the terminal" });
  d.steps.find((s) => s.name === "build/attempt-2")!.detail = "Cause([Fail(Error: cancelled)])";
  const f = runFacts(d);
  assert.deepEqual(f.ending, { kind: "cancelled", step: "build", reason: "cancelled from the terminal" });
  assert.deepEqual(f.failedAttempts.map((a) => a.step), ["build"]);
});

test("a subflow step names its child run, even after a cancel overwrote the step's detail", () => {
  const d = detailOf("cancelled");
  d.steps.push({ name: "check", kind: "step", status: "failed", attempts: 1, detail: "cancelled", threadId: null, result: null, startedAt: d.run.endedAt!, endedAt: d.run.endedAt });
  const journal = [...journalOf("cancelled"), { at: d.run.endedAt!, event: "step_updated", step: "check", set: { detail: "child cancelled.check" } }];
  assert.equal(runFacts(d, {}, journal).steps.find((s) => s.step === "check")?.childRun, "cancelled.check");
});

/** A journaled step, for cases built by hand on top of a recorded run. */
const made = (name: string, kind: RunStep["kind"], status: RunStep["status"], result: unknown, startedAt: string, endedAt: string | null, extra: Partial<RunStep> = {}): RunStep =>
  ({ name, kind, status, attempts: 1, detail: null, threadId: null, result, startedAt, endedAt, ...extra });

test("a failure that paused the run stays a fact after a resume ran the step again and it succeeded", () => {
  const d = detailOf("failed");
  const again = d.steps.find((s) => s.name === "build/attempt-2")!;
  const resumedAt = "2026-12-15T12:00:00.000Z";
  Object.assign(again, { status: "completed", attempts: 2, detail: null, result: { value: { exit: "done", message: "Built." } }, endedAt: "2026-12-15T12:00:01.000Z" });
  Object.assign(d.run, { status: "completed", detail: null, result: { ending: "shipped", message: "Built." }, endedAt: again.endedAt });
  const journal = [
    ...journalOf("failed"),
    { at: resumedAt, event: "run_resumed" },
    { at: resumedAt, event: "step_started", step: "build/attempt-2" },
    { at: again.endedAt!, event: "step_completed", step: "build/attempt-2" },
  ];
  const f = runFacts(d, {}, journal);
  assert.deepEqual(f.failedAttempts.map((a) => [a.step, a.error]), [["build", "timed out after 30 minutes"], ["build/attempt-2", "timed out after 30 minutes"]]);
  assert.equal(f.steps.find((s) => s.step === "build")?.attempts, 3);
  assert.deepEqual(f.ending, { kind: "end", node: "shipped" });
});

test("a command attempt that exited non-zero and was retried is a failed attempt, and a condition's step names the exit it picked", () => {
  const d = detailOf("finished");
  const t = d.run.endedAt!;
  d.steps.push(
    made("test", "step", "completed", { code: 1, output: "1 failing" }, t, t),
    made("test/outcome", "step", "completed", { ok: false, error: "exit code 1" }, t, t),
    made("test/attempt-2", "step", "completed", { code: 0, output: "ok" }, t, t),
    made("rounds", "step", "completed", "otherwise", t, t),
  );
  const f = runFacts(d);
  assert.deepEqual(f.failedAttempts.at(-1), { step: "test", attempt: 1, error: "exit code 1" });
  assert.deepEqual(f.steps.filter((s) => s.step === "test" || s.step === "rounds").map((s) => [s.step, s.exit, s.attempts]), [["test", "0", 2], ["rounds", "otherwise", 1]]);
});

test("a failed run names the step that failed last and wasn't handled, not a failure the flow routed through its failed exit", () => {
  const d = detailOf("cancelled");
  Object.assign(d.run, { status: "paused", detail: "Cause([Fail(Error: boom)])" });
  const t = (s: number) => new Date(Date.parse(d.run.startedAt) + s * 1000).toISOString();
  // a starts first and fails last; b, a branch started later, failed into its failed exit.
  d.steps.push(
    made("a", "agent", "failed", null, t(10), t(40), { detail: "Cause([Fail(Error: boom)])" }),
    made("b/outcome", "step", "completed", { ok: false, error: "refusal" }, t(20), t(30)),
    made("b", "agent", "failed", null, t(20), t(30), { detail: "Cause([Fail(Error: refusal)])" }),
  );
  assert.deepEqual(runFacts(d).ending, { kind: "failed", status: "paused", step: "a", error: "boom" });
  // Cancelled while paused there, before a runner ran it again: still in a.
  Object.assign(d.run, { status: "cancelled", detail: "cancelled from the terminal" });
  d.steps.find((s) => s.name === "review")!.detail = "the runner stopped during this step";
  assert.deepEqual(runFacts(d).ending, { kind: "cancelled", step: "a", reason: "cancelled from the terminal" });
});

test("an agent step cancelled before it reached an agent doesn't take the run's cost away", () => {
  const d = detailOf("finished");
  for (const s of d.steps) if (s.kind === "agent") s.usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2, cost: { amount: 1, currency: "USD" } };
  d.steps.push(made("polish", "agent", "failed", null, d.run.endedAt!, d.run.endedAt, { detail: "cancelled" }));
  assert.deepEqual(runFacts(d).tokens?.cost, { amount: 4, currency: "USD" });
  // An attempt that reached its agent and reported nothing does.
  d.steps.find((s) => s.name === "build")!.usage = undefined;
  assert.equal(runFacts(d).steps.find((s) => s.step === "build")?.tokens?.cost, null);
  assert.equal(runFacts(d).tokens?.cost, null);
});

test("a reject is a choice the flow marks requireReason; a routing answer other than the first choice is not one", () => {
  const d = detailOf("finished");
  const t = d.run.endedAt!;
  const request = { title: "What next?", choices: [{ value: "fix" }, { value: "drop", requireReason: true }, "ask"] };
  d.steps.push(made("decide", "ask", "completed", { choice: "ask" }, t, t, { request }), made("decide#2", "ask", "completed", { choice: "drop", reason: "Out of scope." }, t, t, { request }));
  const f = runFacts(d);
  assert.deepEqual(
    f.steps.filter((s) => s.node === "decide").map((s) => [s.step, s.exit, s.rejected]),
    [["decide", "ask", false], ["decide#2", "drop", true]],
  );
  assert.deepEqual(f.rejects.slice(1), [{ step: "decide#2", choice: "drop", reason: "Out of scope." }]);
});

test("a failure's error is its first line, with no stack trace and no machine path", () => {
  const d = detailOf("cancelled");
  Object.assign(d.run, { status: "paused", detail: "Cause([Die(Error: ENOENT: no such file or directory, open '/Users/someone/wt/x.json'\n    at readFileSync (node:fs:1:1)\n    at /Users/someone/agentflows/src/runner/host.ts:12:3)])" });
  const t = d.run.endedAt!;
  d.steps.push(
    made("a", "agent", "failed", null, t, t, { detail: d.run.detail }),
    made("b/outcome", "step", "completed", { ok: false, error: "C:\\Users\\someone\\wt\\b.sh failed\nmore" }, t, t),
    made("b", "step", "completed", { code: 1 }, t, t),
    made("b/attempt-2", "step", "completed", { code: 0 }, t, t),
  );
  const f = runFacts(d);
  const error = "ENOENT: no such file or directory, open '<path>'";
  assert.deepEqual(f.ending, { kind: "failed", status: "paused", step: "a", error });
  assert.deepEqual(f.failedAttempts, [{ step: "a", attempt: 1, error }, { step: "b", attempt: 1, error: "<path> failed" }]);
  // A link keeps its path.
  d.steps.find((s) => s.name === "b/outcome")!.result = { ok: false, error: "fetch https://github.com/owner/repo/pull/1 failed" };
  assert.equal(runFacts(d).failedAttempts.at(-1)?.error, "fetch https://github.com/owner/repo/pull/1 failed");
});

// Fake values only: shaped like real keys and paths, none of them real.
const FAKE = {
  anthropic: "sk-ant-api03-FAKEfakeFAKEfakeFAKEfake0123",
  github: "ghp_FAKEfakeFAKEfakeFAKEfake0123456789",
  home: "/Users/Some One",
};

test("an error keeps no token, no path with a space in it, no cwd: path and no file:// link", () => {
  const scrub = scrubber({ ...NO_SCRUB, homes: [FAKE.home] });
  const d = detailOf("cancelled");
  const t = d.run.endedAt!;
  const errors = [
    `the agent exited (code 1): 401 invalid x-api-key ${FAKE.anthropic}`,
    `git push failed: GH_TOKEN=${FAKE.github} was refused`,
    "fetch https://api.example.com/v1/x?access_token=FAKEfake0123fake4567 failed",
    `ENOENT: no such file or directory, open '${FAKE.home}/Documents/x/y.json'`,
    "ENOENT: open '/Volumes/Work Disk/repo/x.json'",
    "ENOENT: open /Volumes/Work Disk/repo/x.json failed",
    "spawn failed, cwd:/home/someone/repo/sub",
    "cannot read file:///home/someone/repo/x.ts",
  ];
  errors.forEach((error, i) => d.steps.push(made(`s${i}/outcome`, "step", "completed", { ok: false, error }, t, t), made(`s${i}`, "step", "completed", { code: 1 }, t, t)));
  assert.deepEqual(
    runFacts(d, {}, [], scrub).failedAttempts.map((a) => a.error),
    [
      "the agent exited (code 1): 401 invalid x-api-key <token>",
      "git push failed: GH_TOKEN=<token> was refused",
      "fetch https://api.example.com/v1/x?access_token=<token> failed",
      "ENOENT: no such file or directory, open '<path>'",
      "ENOENT: open '<path>'",
      "ENOENT: open <path> failed",
      "spawn failed, cwd:<path>",
      "cannot read <path>",
    ],
  );
});

test("an option an agent dropped keeps its reason scrubbed, on one line", () => {
  const d = detailOf("finished");
  d.steps.find((s) => s.name === "build")!.ran = {
    agent: "claude",
    requested: null,
    via: "default",
    reported: "claude-opus-5-5",
    dropped: [{ id: "effort", value: "max", why: `claude refused effort=max: no such option in /home/someone/.claude/settings.json (key ${FAKE.anthropic})\nmore` }],
  };
  assert.deepEqual(runFacts(d).models[0].dropped, [{ id: "effort", value: "max", why: "claude refused effort=max: no such option in <path> (key <token>)" }]);
});

test("a permission's tool is one of ACP's kinds; any other kind an agent sends is other", () => {
  const d = detailOf("finished");
  const transcripts = {
    build: [
      { kind: "permission_answered", title: "x", text: "", toolKind: "fetch", allowed: true, by: "auto" },
      { kind: "permission_answered", title: "x", text: "", toolKind: "rm -rf /Users/someone", allowed: true, by: "auto" },
    ].map((l) => JSON.stringify(l)).join("\n"),
  };
  assert.deepEqual(runFacts(d, transcripts).permissions.map((p) => p.tool), ["fetch", "other"]);
});

test("a question left open when the runner died has no tool; the one asked after the resume gets the tool a person answered", () => {
  const d = detailOf("finished");
  const build = d.steps.find((s) => s.name === "build")!;
  const at = (plus: number) => new Date(Date.parse(build.startedAt) + plus).toISOString();
  d.steps.push(
    made("build/permission-1", "ask", "failed", null, at(1), at(2), { detail: "the runner stopped during this step" }),
    made("build/permission-2", "ask", "completed", { choice: "approve" }, at(3), at(4)),
  );
  const transcripts = { build: JSON.stringify({ kind: "permission_answered", title: "x", text: "", toolKind: "edit", allowed: true, by: "person" }) };
  assert.deepEqual(
    runFacts(d, transcripts).permissions.map((p) => [p.step, p.tool, p.allowed]),
    [["build/permission-1", null, null], ["build/permission-2", "edit", true]],
  );
  // Nobody answered permission-1: no one is named, and no person's time is given.
  assert.deepEqual(
    runFacts(d, transcripts).permissions.map((p) => [p.by, p.waitedMs]),
    [[null, null], ["person", Date.parse(at(4)) - Date.parse(at(3))]],
  );
});

test("an End node's message is never an exit: every End node the flow has, not only the one the run ended at", () => {
  const d = detailOf("cancelled");
  const t = d.run.endedAt!;
  // A branch reached its End node "early" with a short message; the run was then cancelled in another branch.
  d.steps.push(made("early", "step", "completed", "Done", t, t), made("pick", "step", "completed", "otherwise", t, t));
  const exits = (ends?: Set<string>) => runFacts(d, {}, [], scrubber(), ends).steps.filter((s) => s.step === "early" || s.step === "pick").map((s) => s.exit);
  assert.deepEqual(exits(new Set(["early"])), [null, "otherwise"]);
});

test("the model an agent reports is scrubbed and cut as an error is", () => {
  const d = detailOf("finished");
  d.steps.find((s) => s.name === "build")!.ran = { agent: "local", requested: null, via: "default", reported: `/home/someone/models/x.gguf\n${"y".repeat(900)}` };
  assert.equal(runFacts(d).models[0].reported, "<path>");
});

/** A copy of a recorded run in a fresh runs folder, with its project a git repo whose origin is `origin`. */
function runWithProject(id: string, origin: string) {
  const root = mkdtempSync(join(tmpdir(), "flows-facts-"));
  const project = join(root, "Secret Project");
  mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", origin]);
  cpSync(join(runs, id), join(root, "runs", id), { recursive: true });
  return { root, project, dir: join(root, "runs", id) };
}

test("readRunFacts scrubs with this machine's context: a secret environment value, the run's project folder and its repo's links", () => {
  const { project, dir } = runWithProject("failed", "https://github.com/acme/secret-repo.git");
  const file = join(dir, "run.json");
  const d = JSON.parse(readFileSync(file, "utf8")) as RunDetail;
  const secret = "plain-fake-value-0123";
  d.run.input = { project };
  d.run.detail = `Cause([Fail(Error: push from ${project} with ${secret} to https://github.com/acme/secret-repo/pull/3 failed)])`;
  // workflow.ts as the runner writes it: the flow's End node is "shipped", so its step's result is no exit.
  d.steps.push(made("shipped", "step", "completed", "Done", d.run.updatedAt, d.run.updatedAt));
  writeFileSync(file, JSON.stringify(d));
  const flows = { facts: { nodes: [{ id: "build", kind: "agent" }, { id: "shipped", kind: "end" }] } };
  writeFileSync(join(dir, "workflow.ts"), `// Generated\nconst PREFIX = "flow-facts";\nconst ORDER = ["facts"];\nconst FLOWS = ${JSON.stringify(flows, null, 2)};\nconst DEFAULT_RUNTIME_MODE = undefined;\n`);
  process.env.FAKE_API_TOKEN = secret;
  try {
    const f = readRunFacts(dir)!;
    assert.deepEqual(f.ending, { kind: "failed", status: "paused", step: "build", error: "push from <project> with <token> to <project> failed" });
    assert.equal(f.steps.find((s) => s.step === "shipped")?.exit, null);
  } finally {
    delete process.env.FAKE_API_TOKEN;
  }
});

test("a run a flow stopped ends failed in the step the stop interrupted", () => {
  const d = detailOf("cancelled");
  // The Human step wasn't answered in time: the flow stopped the run, and the runner journaled the step as cancelled.
  Object.assign(d.run, { status: "stopped", detail: '"Review" was not answered in time' });
  assert.deepEqual(runFacts(d).ending, { kind: "failed", status: "stopped", step: "review", error: '"Review" was not answered in time' });
  assert.deepEqual(runFacts(d).failedAttempts, [], "an interrupted step didn't fail on its own: the stop's reason is the ending's error");
});

test("approve for this step: the person's answer is the person's, the runner's own allows between and after keep their own by, and tools stay paired", () => {
  const d = detailOf("finished");
  const build = d.steps.find((s) => s.name === "build")!;
  const at = (plus: number) => new Date(Date.parse(build.startedAt) + plus).toISOString();
  d.steps.push(
    made("build/permission-1", "ask", "completed", { choice: "approve for this step" }, at(1), at(2)),
    made("build/permission-2", "ask", "completed", { choice: "deny" }, at(5), at(6)),
  );
  const line = (toolKind: string, allowed: boolean, by: string) => JSON.stringify({ kind: "permission_answered", title: "x", text: "", toolKind, allowed, by });
  const transcripts = {
    build: [line("execute", true, "person"), line("read", true, "own-folders"), line("edit", false, "person"), line("execute", true, "approved-for-step")].join("\n"),
  };
  assert.deepEqual(
    runFacts(d, transcripts).permissions.map((p) => [p.step, p.tool, p.allowed, p.by]),
    [
      ["build/permission-1", "execute", true, "person"],
      ["build/permission-2", "edit", false, "person"],
      ["build", "read", true, "own-folders"],
      ["build", "execute", true, "approved-for-step"],
    ],
  );
});
