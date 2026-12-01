import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sweepWorktrees } from "../src/server/cleanup.ts";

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
