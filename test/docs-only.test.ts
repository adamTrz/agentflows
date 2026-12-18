// scripts/docs-only.sh, the allow-list CI's docs-only fast path reads (#538), and the guard that keeps it honest:
// no test may read a file the list calls docs-only, or a change to that file would skip the tests that read it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const script = join(root, "scripts/docs-only.sh");

const docsOnly = (...paths: string[]) => {
  const result = spawnSync("sh", [script], { input: paths.map((p) => `${p}\n`).join(""), encoding: "utf8" });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  return result.status === 0;
};

test("ADRs, research notes, guide pages and root notes such as CONTEXT.md and CHANGELOG.md are docs-only", () => {
  for (const path of ["docs/adr/0001-built-in-runner-t3-optional.md", "docs/research/live-demo.md", "docs/guide/running.md", "docs/guide/assets/README.md", "docs/index.md", "CONTEXT.md", "CHANGELOG.md"]) {
    assert.equal(docsOnly(path), true, path);
  }
  assert.equal(docsOnly("docs/adr/0004-block-set.md", "CONTEXT.md"), true);
});

test("files tests or the package read get the full run", () => {
  for (const path of [
    "docs/agents/review-rules.md",
    "docs/agents/merging.md",
    "docs/research/external-contributions.md",
    "SPEC.md",
    "AGENTS.md",
    "README.md",
    "skills/handoff/SKILL.md",
    "flows/implement-chain/README.md",
    "sims/x.md",
    "test/fixtures/playground-seed/issues/1-slugify.md",
    "docs/.vitepress/config.mts",
    "docs/public/logo.svg",
    "docs/guide/assets/run.png",
    "docs/qa/second-machine.md",
    "src/cli.ts",
  ]) {
    assert.equal(docsOnly(path), false, path);
  }
});

test("one full-run file among docs-only ones gets the full run, and so does no file at all", () => {
  assert.equal(docsOnly("docs/adr/0004-block-set.md", "src/cli.ts"), false);
  assert.equal(docsOnly("CONTEXT.md", "docs/agents/review-rules.md"), false);
  assert.equal(docsOnly(), false);
});

/** Every .ts file under test/, fixtures included. */
const testSources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? testSources(path) : entry.name.endsWith(".ts") ? [path] : [];
  });

test("no test names a docs-only file or a folder that holds one", () => {
  const tracked = spawnSync("git", ["ls-files", "*.md"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const listed = tracked.filter((path) => docsOnly(path));
  assert.ok(listed.some((path) => path.startsWith("docs/adr/")), "no ADR is docs-only");
  const folders = new Set(listed.flatMap((path) => path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = [
    ...listed.map((path) => ({ path, pattern: new RegExp(`${escape(path)}(?![\\w.-])`) })),
    // A folder counts as read when a quoted string ends at it: "docs/adr", '../docs/adr/'. A top-level one only with
    // its trailing slash, "../docs/", so a word such as an MCP server named "docs" doesn't count.
    ...[...folders].map((path) => ({ path: `${path}/`, pattern: new RegExp(`(^|[/"'\`])${escape(path)}${path.includes("/") ? "/?" : "/"}["'\`]`) })),
    // Or when it is built from quoted parts: join(root, "docs", "adr").
    ...[...folders].filter((path) => path.includes("/")).map((path) => ({ path: `${path}/`, pattern: new RegExp(path.split("/").map((part) => `["'\`]${escape(part)}["'\`]`).join("\\s*,\\s*")) })),
  ];
  for (const file of testSources(join(root, "test"))) {
    if (file === new URL(import.meta.url).pathname) continue;
    // Comments only cite a page; code is what reads one.
    const code = readFileSync(file, "utf8").split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");
    for (const { path, pattern } of named) {
      assert.ok(!pattern.test(code), `${file.slice(root.length)} reads ${path}: take it out of scripts/docs-only.sh's allow-list`);
    }
  }
});

test("both verify jobs classify a PR to main with main's copy of the script, and skip every later step on the fast path", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  for (const job of ["verify", "verify-node24"]) {
    const start = workflow.indexOf(`\n  ${job}:\n`);
    assert.ok(start >= 0, `${job} not found in ci.yml`);
    const end = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
    const body = workflow.slice(start, end < 0 ? undefined : start + 1 + end);
    assert.match(body, /git show HEAD\^1:scripts\/docs-only\.sh/, job);
    // Every step after the scope step skips on the fast path.
    const steps = body.split(/\n {6}- /).slice(1);
    const scope = steps.findIndex((s) => s.startsWith("id: scope"));
    assert.ok(scope >= 0, `${job} has no scope step`);
    assert.match(steps[scope], /\[ "\$GITHUB_BASE_REF" = main \] \|\| exit 0/, `${job}: the fast path is only for PRs to main`);
    for (const step of steps.slice(scope + 1)) {
      assert.match(step, /if: steps\.scope\.outputs\.docs_only != 'true'/, `${job}: ${step.split("\n")[0]}`);
    }
  }
});
