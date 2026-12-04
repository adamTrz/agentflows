import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { checkReadiness } from "../src/model/validate.ts";
import { answerQuestion } from "../src/runner/host.ts";
import type { RunDetail } from "../src/model/run.ts";
import { simulate } from "../src/sim/run.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "t3f-wt-"));

const root = new URL("..", import.meta.url).pathname;
const library = loadLibrary(join(root, "flows"));

/** Answers each question as it opens, in order. */
function answerer(runsDir: string, runId: string, answers: { step: string; choice: string; reason?: string }[]) {
  const timer = setInterval(() => {
    const file = join(runsDir, runId, "run.json");
    if (!existsSync(file) || !answers.length) return;
    const detail: RunDetail = JSON.parse(readFileSync(file, "utf8"));
    const open = detail.steps.find((s) => s.kind === "ask" && s.status === "running");
    if (open?.name === answers[0].step) {
      const a = answers.shift()!;
      answerQuestion(runsDir, runId, a.step, a.choice, a.reason);
    }
  }, 100);
  return () => clearInterval(timer);
}

test("all flows are ready", () => {
  for (const flow of library.values()) assert.deepEqual(checkReadiness(flow, library), [], flow.id);
});

test("implement chain: plan, approval, build, verify, review loop, PR draft, ship approval", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  // Uncommitted, as `agentflows init` leaves it: git does not carry it into the flow worktree.
  mkdirSync(join(sample, ".agentflows"));
  writeFileSync(join(sample, ".agentflows/project.json"), JSON.stringify({ tickets: { kind: "azure", url: "https://dev.azure.com/o/p" } }));
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  const stop = answerer(runsDir, "r1", [
    { step: "approve-plan", choice: "implement" },
    { step: "approve-ship", choice: "approve" },
  ]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md" }, script, runsDir, "r1");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.deepEqual(detail.run.result, { ending: "ship-approved", message: (detail.run.result as { message: string }).message });
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names, [
    "title/0", "worktree", "has-plan", "plan", "approve-plan", "build", "verify", "review", "review-guard", "build#2", "verify#2", "review#2", "pr-draft", "approve-ship", "ship-approved",
  ].filter((n) => n !== "title/0"));
  const verify = detail.steps.find((s) => s.name === "verify")!.result as { code: number };
  assert.equal(verify.code, 0, "sample repo tests ran for real and passed");
  const worktree = (detail.steps.find((s) => s.name === "worktree")!.result as { output: string }).output.trim();
  assert.ok(worktree.startsWith(process.env.AGENTFLOWS_WORKTREES!) && existsSync(join(worktree, "slugify.js")), worktree);
  assert.match((detail.run.result as { message: string }).message, new RegExp(`Worktree: ${worktree}$`));
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: sample }).toString(), "?? .agentflows/\n", "the checkout itself is untouched");
  const child: RunDetail = JSON.parse(readFileSync(join(runsDir, "r1.review", "run.json"), "utf8"));
  // Steps run in the worktree, which lacks the project file, so the ticket rule points at the main checkout's copy.
  assert.ok(!existsSync(join(worktree, ".agentflows/project.json")));
  for (const step of [detail.steps.find((s) => s.name === "plan"), child.steps.find((s) => s.name === "spec@1")])
    assert.ok(String(step?.detail).includes(`${sample}/.agentflows/project.json`), `${step?.name} reads the tracker from the main checkout`);
  assert.deepEqual(new Set(child.steps.map((s) => s.name)), new Set(["standards@0", "spec@1", "check-standards@0", "check-spec@1", "merge", "report", "verify-findings", "findings"]));
});

test("implement chain: a plan passed in by the calling flow is built without a second plan or approval", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  writeFileSync(join(sample, ".env"), "NPM_AUTH_TOKEN=x\n");
  const stop = answerer(runsDir, "r3", [{ step: "approve-ship", choice: "approve" }]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", message: "Plan: strip punctuation in slugify.js." }, script, runsDir, "r3");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names.slice(0, 3), ["worktree", "has-plan", "build"]);
  assert.ok(!names.includes("plan") && !names.includes("approve-plan"));
  const worktree = (detail.steps.find((s) => s.name === "worktree")!.result as { output: string }).output.trim();
  assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "NPM_AUTH_TOKEN=x\n", ".env is carried into the new worktree");
});

test("implement chain: a retry with the approved plan and an earlier worktree builds there without making another", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const worktree = join(process.env.AGENTFLOWS_WORKTREES!, "earlier");
  execFileSync("git", ["worktree", "add", "-q", "-b", "flows/earlier", worktree], { cwd: sample });
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  const stop = answerer(runsDir, "r4", [{ step: "approve-ship", choice: "approve" }]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", message: "Plan: strip punctuation.", worktree }, script, runsDir, "r4");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names.slice(0, 2), ["has-plan", "build"]);
  assert.ok(!names.includes("worktree") && !names.includes("plan"));
  assert.equal(execFileSync("git", ["worktree", "list"], { cwd: sample }).toString().trim().split("\n").length, 2, "no third worktree");
});

test("a replay after a crash reuses journaled steps and keeps step names", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = { agents: { prs: [{ exit: "done", message: "p", delayMs: 5 }], board: [{ exit: "done", message: "b", delayMs: 5 }], bugs: [{ exit: "done", message: "g", delayMs: 5 }], digest: [{ exit: "done", message: "d", delayMs: 5 }] } };
  // First runner: runs until the question, then is killed.
  const first = simulate("morning-digest", library, {}, script, runsDir, "r2");
  const runFile = join(runsDir, "r2", "run.json");
  while (!existsSync(runFile) || JSON.parse(readFileSync(runFile, "utf8")).run.status !== "waiting") await new Promise((r) => setTimeout(r, 50));
  process.kill(JSON.parse(readFileSync(join(runsDir, "r2", "lock"), "utf8")).pid, "SIGKILL");
  await first;
  const mid: RunDetail = JSON.parse(readFileSync(runFile, "utf8"));
  assert.equal(mid.run.status, "waiting");
  assert.deepEqual(mid.steps.filter((s) => s.status === "completed").map((s) => s.name).sort(), ["board@1", "bugs@2", "digest", "gathered", "prs@0"]);
  // Second runner: same run id, fresh script counters; completed agents must not run again.
  const replayScript = { agents: {} };
  const stop = answerer(runsDir, "r2", [{ step: "choose", choice: "bug", reason: "BUG-1" }]);
  const second = await simulate("morning-digest", library, {}, replayScript, runsDir, "r2");
  stop();
  assert.equal(second.run.status, "completed", String(second.run.detail));
  assert.equal((second.run.result as { ending: string }).ending, "focus-chosen");
});

test("the other flows run to an ending in the simulator, with a title that says what the run is about", async () => {
  const cases: [string, Record<string, string>, { step: string; choice: string; reason?: string }[], string, string?][] = [
    ["two-axis-review", { project: "/tmp", ticket: "TICKET-1" }, [], "clean"],
    ["verify-ticket", { workItem: "4242", project: "/tmp" }, [], "reported"],
    ["morning-digest", {}, [{ step: "choose", choice: "review", reason: "#40" }], "focus-chosen"],
    ["pr-review", { project: "/tmp/repo", pr: "https://ghe.example.com/o/r/pull/123" }, [], "clean", "PR review: PR #123 · repo"],
    ["ticket-to-fix", { project: "/tmp/repo", ticket: "4242", verify: "npm test" }, [{ step: "decide", choice: "drop" }], "dropped", "Ticket to fix: 4242 · repo"],
  ];
  for (const [id, input, answers, ending, title] of cases) {
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const script = JSON.parse(readFileSync(join(root, `sims/${id}.sim.json`), "utf8"));
    for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
    const stop = answerer(runsDir, id, answers);
    const detail = await simulate(id, library, input, script, runsDir, id);
    stop();
    assert.equal(detail.run.status, "completed", `${id}: ${detail.run.detail}`);
    assert.equal((detail.run.result as { ending: string }).ending, ending, id);
    if (title) assert.equal(detail.run.title, title);
  }
});
