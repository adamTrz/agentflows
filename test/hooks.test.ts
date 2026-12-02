import "./git-isolation.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const hooks = new URL("../.githooks", import.meta.url).pathname;

const repoUsingHooks = () => {
  const repo = mkdtempSync(join(tmpdir(), "t3f-hook-"));
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.hooksPath", hooks);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc" } }));
  writeFileSync(join(repo, "README.md"), "docs\n");
  git("add", "-A");
  return { repo, commit: () => git("commit", "-qm", "change") };
};

test("pre-commit lets a commit through, with a note, in a worktree without installed dependencies", () => {
  const { commit } = repoUsingHooks();
  const result = commit();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /skipping the typecheck.*npm ci/i);
});

test("pre-commit rejects the commit when the typecheck fails", () => {
  const { repo, commit } = repoUsingHooks();
  const tsc = join(repo, "node_modules/.bin/tsc");
  mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
  writeFileSync(tsc, "#!/bin/sh\necho 'error TS2322: type error' >&2\nexit 2\n");
  chmodSync(tsc, 0o755);
  const result = commit();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /TS2322/);
});
