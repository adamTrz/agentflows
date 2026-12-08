import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openRunFolders, sweepWorktrees } from "../src/server/cleanup.ts";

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
