import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { checkReadiness } from "../src/model/validate.ts";
import { answerQuestion, type RunDetail } from "../src/runner/runner.ts";
import { simulate } from "../src/sim/run.ts";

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
    "title/0", "plan", "approve-plan", "build", "verify", "review", "review-guard", "build#2", "verify#2", "review#2", "pr-draft", "approve-ship", "ship-approved",
  ].filter((n) => n !== "title/0"));
  const verify = detail.steps.find((s) => s.name === "verify")!.result as { code: number };
  assert.equal(verify.code, 0, "sample repo tests ran for real and passed");
  const child: RunDetail = JSON.parse(readFileSync(join(runsDir, "r1.review", "run.json"), "utf8"));
  assert.deepEqual(new Set(child.steps.map((s) => s.name)), new Set(["standards@0", "spec@1", "check-standards@0", "check-spec@1", "merge", "report", "verify-findings", "findings"]));
});

test("a runner killed mid-run is resumed from its snapshot, reusing journaled steps", async () => {
  const flowsRoot = mkdtempSync(join(tmpdir(), "t3f-root-"));
  symlinkSync(join(root, "flows"), join(flowsRoot, "flows"));
  mkdirSync(join(flowsRoot, "sims"));
  const script = { agents: { prs: [{ exit: "done", message: "p", delayMs: 5 }], board: [{ exit: "done", message: "b", delayMs: 5 }], bugs: [{ exit: "done", message: "g", delayMs: 5 }], digest: [{ exit: "done", message: "d", delayMs: 5 }] } };
  writeFileSync(join(flowsRoot, "sims", "morning-digest.sim.json"), JSON.stringify(script));
  const runsDir = join(flowsRoot, ".runs");
  // First process: a real runner, killed at the question (as if the machine died).
  const runner = spawn(process.execPath, [join(root, "src/cli.ts"), "run", "morning-digest", "--run-id", "r2", "--root", flowsRoot], { stdio: "ignore" });
  let mid: RunDetail | undefined;
  for (let i = 0; i < 100 && mid?.run.status !== "waiting"; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (existsSync(join(runsDir, "r2", "run.json"))) mid = JSON.parse(readFileSync(join(runsDir, "r2", "run.json"), "utf8"));
  }
  runner.kill("SIGKILL");
  await once(runner, "exit");
  assert.equal(mid?.run.status, "waiting");
  assert.deepEqual(mid!.steps.filter((s) => s.status === "completed").map((s) => s.name).sort(), ["board@1", "bugs@2", "digest", "gathered", "prs@0"]);
  assert.ok(existsSync(join(runsDir, "r2", "lock")), "the dead runner left its lock");
  // Second process: same run id, an edited flow file, no agent answers; completed agents must not run again.
  const edited = new Map(library);
  edited.set("morning-digest", { ...library.get("morning-digest")!, name: "Edited" });
  const stop = answerer(runsDir, "r2", [{ step: "choose", choice: "bug", reason: "BUG-1" }]);
  const second = await simulate("morning-digest", edited, {}, { agents: {} }, runsDir, "r2");
  stop();
  assert.equal(second.run.status, "completed", String(second.run.detail));
  assert.equal((second.run.result as { ending: string }).ending, "focus-chosen");
  assert.ok(!second.run.title.startsWith("Edited"), "the run used its snapshot, not the edited flow");
  assert.ok(!existsSync(join(runsDir, "r2", "lock")), "the lock is released when the run ends");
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
