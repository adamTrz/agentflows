import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openRunFolders, sweepKeepingOpenRuns, sweepWorktrees } from "../src/server/cleanup.ts";
import { openT3RunFolders } from "../src/server/t3-runs.ts";
import { readHandoffs, recordHandoff } from "../src/handoff.ts";

const root = new URL("..", import.meta.url).pathname;

test("sweep removes idle clean worktrees, keeps uncommitted work and branches with their own commits", () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd }).toString().trim();
  for (const name of ["clean", "dirty", "committed"]) git(sample, "worktree", "add", "-q", "-b", `flows/${name}`, join(wts, name));
  writeFileSync(join(sample, ".gitignore"), "node_modules\n");
  for (const name of ["dirty", "committed"]) writeFileSync(join(wts, name, ".gitignore"), "node_modules\n");
  mkdirSync(join(wts, "dirty", "node_modules"));
  writeFileSync(join(wts, "dirty", "slugify.js"), "changed\n");
  git(join(wts, "committed"), "add", "-A");
  git(join(wts, "committed"), "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "work");

  const report = sweepWorktrees(wts, { cleanDays: 0, dirtyDays: 0 });
  const action = (name: string) => report.find((r) => r.path === join(wts, name))?.action;

  assert.equal(action("clean"), "removed");
  assert.ok(!existsSync(join(wts, "clean")));
  assert.equal(git(sample, "branch", "--list", "flows/clean"), "", "a branch with nothing of its own goes too");

  assert.equal(action("dirty"), "node_modules");
  assert.ok(existsSync(join(wts, "dirty", "slugify.js")) && !existsSync(join(wts, "dirty", "node_modules")));

  assert.equal(action("committed"), "removed");
  assert.notEqual(git(sample, "branch", "--list", "flows/committed"), "", "a branch with its own commit stays");

  const fresh = sweepWorktrees(wts);
  assert.ok(fresh.every((r) => r.action === "kept"), "recently used worktrees are left alone");
});

test("sweep removes untracked .env files from idle worktrees it keeps or removes, and leaves tracked ones and recently used worktrees alone", () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd }).toString().trim();
  writeFileSync(join(sample, ".env.example"), "TOKEN=\n");
  git(sample, "add", ".env.example");
  git(sample, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "example");
  for (const name of ["clean", "dirty", "fresh"]) {
    git(sample, "worktree", "add", "-q", "-b", `flows/${name}`, join(wts, name));
    // Not gitignored in the sample repo, so each copy shows as untracked.
    for (const f of [".env", ".env.local"]) writeFileSync(join(wts, name, f), "TOKEN=secret\n");
  }
  writeFileSync(join(wts, "dirty", "slugify.js"), "changed\n");
  writeFileSync(join(wts, "dirty", ".envrc"), "use node\n");

  const idle = sweepWorktrees(wts, { cleanDays: 0, dirtyDays: 0, keep: new Set([join(wts, "fresh")]) });
  const action = (name: string) => idle.find((r) => r.path === join(wts, name))?.action;
  assert.equal(action("clean"), "removed", "an untracked .env no longer blocks the removal");
  assert.ok(!existsSync(join(wts, "clean")));
  assert.equal(action("dirty"), "kept");
  assert.ok(existsSync(join(wts, "dirty", "slugify.js")), "uncommitted work stays");
  assert.ok(!existsSync(join(wts, "dirty", ".env")) && !existsSync(join(wts, "dirty", ".env.local")), "a kept worktree loses its .env copies");
  assert.ok(existsSync(join(wts, "dirty", ".env.example")), "a tracked .env file stays");
  assert.ok(existsSync(join(wts, "dirty", ".envrc")), "only .env and .env.* go, not .envrc");
  assert.ok(existsSync(join(wts, "fresh", ".env")), "a worktree an open run works in keeps its .env");

  const recent = sweepWorktrees(wts);
  assert.ok(recent.every((r) => r.action === "kept"));
  assert.ok(existsSync(join(wts, "fresh", ".env")), "a recently used worktree keeps its .env");
});

test("sweep keeps the worktrees an open runner run works in, and takes them once the run has ended", () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const runs = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  for (const name of ["flow", "step"]) execFileSync("git", ["worktree", "add", "-q", "-b", `flows/${name}`, join(wts, name)], { cwd: sample });
  const run = (endedAt: string | null) => {
    mkdirSync(join(runs, "r"), { recursive: true });
    const steps = [
      { name: "worktree", result: { code: 0, output: join(wts, "flow") + "\n" } },
      { name: "plan", session: { cwd: join(wts, "step"), runtimeMode: "full-access" } },
    ];
    writeFileSync(join(runs, "r", "run.json"), JSON.stringify({ run: { runId: "r", endedAt }, steps }));
  };
  const before = process.env.AGENTFLOWS_WORKTREES;
  process.env.AGENTFLOWS_WORKTREES = wts;
  try {
    run(null);
    assert.deepEqual([...openRunFolders(runs)].sort(), [join(wts, "flow"), join(wts, "step")]);
    const open = sweepWorktrees(wts, { cleanDays: 0, dirtyDays: 0, keep: openRunFolders(runs) });
    assert.deepEqual(open.map((r) => [r.action, r.reason]), [["kept", "an open run works in it"], ["kept", "an open run works in it"]]);
    run("2026-12-04T00:00:00.000Z");
    const ended = sweepWorktrees(wts, { cleanDays: 0, dirtyDays: 0, keep: openRunFolders(runs) });
    assert.deepEqual(ended.map((r) => r.action), ["removed", "removed"]);
  } finally {
    if (before === undefined) delete process.env.AGENTFLOWS_WORKTREES;
    else process.env.AGENTFLOWS_WORKTREES = before;
  }
});

// A `t3` CLI stand-in: `workflow list` gives `runs`, `workflow show` gives each run's steps and input.
const fakeT3 = (runs: { runId: string; status: string; endedAt: string | null; parentRunId?: string; worktree?: string; input?: Record<string, unknown> | null }[]) => async (args: string[]) => {
  if (args[1] === "list") return JSON.stringify(runs.map(({ worktree, input, ...r }) => ({ workflow: "flow-implement-chain", parentRunId: null, ...r })));
  const run = runs.find((r) => r.runId === args.at(-1));
  if (args[1] !== "show" || !run) throw new Error(`t3 ${args.join(" ")}: no such run`);
  const steps = run.worktree ? [{ name: "worktree", kind: "command", status: "done", result: { code: 0, output: run.worktree + "\n" } }] : [];
  return JSON.stringify({ run: { runId: run.runId, status: run.status, input: run.input ?? (run.input === null ? null : {}) }, steps });
};

test("sweep keeps the worktrees an open T3 run works in, with their .env copies, whatever their idle time", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const runs = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  for (const name of ["own", "given", "child", "ended"]) {
    execFileSync("git", ["worktree", "add", "-q", "-b", `flows/${name}`, join(wts, name)], { cwd: sample });
    writeFileSync(join(wts, name, ".env"), "SECRET=1\n");
  }
  const before = process.env.AGENTFLOWS_WORKTREES;
  process.env.AGENTFLOWS_WORKTREES = wts;
  try {
    const cli = fakeT3([
      { runId: "t3-own", status: "running", endedAt: null, worktree: join(wts, "own") },
      { runId: "t3-given", status: "waiting", endedAt: null, input: { worktree: join(wts, "given") + "/" } },
      { runId: "t3-child", status: "running", endedAt: null, parentRunId: "t3-own", worktree: join(wts, "child") },
      { runId: "t3-ended", status: "completed", endedAt: "2026-12-04T00:00:00.000Z", worktree: join(wts, "ended") },
    ]);
    const folders = await openT3RunFolders({ cli, runInputs: () => new Map() });
    assert.deepEqual([...folders].sort(), [join(wts, "child"), join(wts, "given"), join(wts, "own")]);
    const { report, t3Error } = await sweepKeepingOpenRuns(runs, () => openT3RunFolders({ cli, runInputs: () => new Map() }), wts, { cleanDays: 0, dirtyDays: 0 });
    assert.equal(t3Error, null);
    assert.deepEqual(
      report.map((r) => [r.path, r.action]),
      [[join(wts, "child"), "kept"], [join(wts, "ended"), "removed"], [join(wts, "given"), "kept"], [join(wts, "own"), "kept"]],
    );
    for (const name of ["own", "given", "child"]) assert.ok(existsSync(join(wts, name, ".env")), `${name} keeps its .env`);
  } finally {
    if (before === undefined) delete process.env.AGENTFLOWS_WORKTREES;
    else process.env.AGENTFLOWS_WORKTREES = before;
  }
});

test("sweep keeps every worktree, .env copies included, when T3's runs can't be read", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  const runs = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  execFileSync("git", ["worktree", "add", "-q", "-b", "flows/idle", join(wts, "idle")], { cwd: sample });
  writeFileSync(join(wts, "idle", ".env"), "SECRET=1\n");
  const down = async () => {
    throw new Error("t3 workflow list --json: connection refused");
  };
  // T3 lists an open run, then can't show it.
  const half = fakeT3([{ runId: "t3-gone", status: "running", endedAt: null }]);
  const showFails = async (args: string[]) => (args[1] === "list" ? half(args) : down());
  // T3 shows an open run but not its input, and T3's database has none either.
  const noInput = fakeT3([{ runId: "t3-retry", status: "running", endedAt: null, input: null }]);
  for (const [cli, error] of [
    [down, "t3 workflow list --json: connection refused"],
    [showFails, "t3 workflow list --json: connection refused"],
    [noInput, "the input of open T3 run t3-retry could not be read"],
  ] as const) {
    const { report, t3Error } = await sweepKeepingOpenRuns(runs, () => openT3RunFolders({ cli, runInputs: () => new Map() }), wts, { cleanDays: 0, dirtyDays: 0 });
    assert.equal(t3Error, error);
    assert.deepEqual(report.map((r) => [r.path, r.action]), [[join(wts, "idle"), "kept"]]);
    assert.ok(existsSync(join(wts, "idle", ".env")));
  }
  // With no T3 CLI configured there are no T3 runs, so the idle worktree goes.
  const { report } = await sweepKeepingOpenRuns(runs, null, wts, { cleanDays: 0, dirtyDays: 0 });
  assert.deepEqual(report.map((r) => r.action), ["removed"]);
});

test("the sweep keeps hand-off records: a T3 run's folder with only handoffs.json counts as no open run and is left in place", async () => {
  const runs = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const wts = mkdtempSync(join(tmpdir(), "t3f-wt-"));
  recordHandoff(runs, "wr_t3run", { target: "t3", threadId: null, brief: "b" });
  assert.deepEqual([...openRunFolders(runs)], []);
  await sweepKeepingOpenRuns(runs, null, wts, { cleanDays: 0, dirtyDays: 0 });
  assert.equal(readHandoffs(runs, "wr_t3run").records.length, 1);
});
