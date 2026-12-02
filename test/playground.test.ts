import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const root = new URL("..", import.meta.url).pathname;
const seedDir = join(root, "test/fixtures/playground-seed");
const REPO = "fixture_owner/playground";

const spec = [
  { fn: "slugify", input: "Hello World", expected: "hello-world", bug: "" },
  { fn: "slugify", input: "  Hello, World!  ", expected: "hello-world", bug: "punctuation" },
  { fn: "slugify", input: "a  -  b", expected: "a-b", bug: "repeated dashes" },
  { fn: "parseDuration", input: "45m", expected: 45, bug: "" },
  { fn: "parseDuration", input: "2h", expected: 120, bug: "" },
  { fn: "parseDuration", input: "1h30m", expected: 90, bug: "hours plus minutes" },
];

/** Runs the spec against a fixture checkout and returns the bugs it shows. */
async function failingCases(dir: string) {
  const { slugify } = await import(pathToFileURL(join(dir, "slugify.js")).href);
  const { parseDuration } = await import(pathToFileURL(join(dir, "duration.js")).href);
  const fns: Record<string, (x: string) => unknown> = { slugify, parseDuration };
  return spec.filter((c) => fns[c.fn](c.input) !== c.expected).map((c) => c.bug || `unexpected: ${c.fn}(${c.input})`);
}

function sampleRepo() {
  return execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
}

const npmTest = (cwd: string) => spawnSync("npm", ["test"], { cwd, encoding: "utf8" });

test("the local fixture's own tests pass and miss exactly the seeded bugs", async () => {
  const sample = sampleRepo();
  assert.equal(npmTest(sample).status, 0);
  assert.deepEqual(await failingCases(sample), ["punctuation", "repeated dashes", "hours plus minutes"]);
  assert.match(readFileSync(join(sample, "TICKET.md"), "utf8"), /^# TICKET-1: slugify should strip punctuation and trim dashes\n\nAcceptance:/);
  assert.equal(execFileSync("git", ["log", "--format=%s"], { cwd: sample }).toString().trim(), "fixture baseline");
});

test("the seeded PRs: the duration fix fixes its bug, the slugify shortcut misses repeated dashes", async () => {
  for (const [pull, bugs] of [["fix-duration", ["punctuation", "repeated dashes"]], ["slugify-shortcut", ["repeated dashes", "hours plus minutes"]]] as const) {
    const dir = mkdtempSync(join(tmpdir(), `t3f-${pull}-`));
    cpSync(join(root, "test/fixtures/playground"), dir, { recursive: true });
    cpSync(join(seedDir, "pulls", pull), dir, { recursive: true });
    assert.equal(npmTest(dir).status, 0, pull);
    assert.deepEqual(await failingCases(dir), bugs, pull);
  }
});

function seedEnv() {
  const dir = mkdtempSync(join(tmpdir(), "t3f-seed-"));
  const config = join(dir, "playground.json");
  writeFileSync(config, JSON.stringify({ repo: REPO }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(root, "test/fake-gh.ts")}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const state = join(dir, "gh.json");
  const env = { ...process.env, AGENTFLOWS_PLAYGROUND_CONFIG: config, FAKE_GH_STATE: state, AGENTFLOWS_GH: join(bin, "gh") };
  const seed = (...args: string[]) => spawnSync(process.execPath, [join(root, "scripts/seed-playground.ts"), ...args], { env, encoding: "utf8" });
  const gh = () => (existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : undefined);
  return { dir, seed, gh };
}

test("the seed dry run lists the testing plan's items and touches nothing", () => {
  const { seed, gh } = seedEnv();
  const out = seed(REPO, "--dry-run");
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.trim().split("\n").slice(1), [
    "- label agentflows-run",
    `- branch main from test/fixtures/playground, tag baseline, in ${REPO}`,
    "- issue: slugify should strip punctuation and trim dashes",
    "- issue: Durations with hours and minutes are parsed wrong",
    "- issue: Support localized slugs",
    "- pull request from seed/fix-duration (tag baseline-fix-duration) into main: Add minutes to hours in parseDuration",
    "- pull request from seed/slugify-shortcut (tag baseline-slugify-shortcut) into main: Strip punctuation in slugify",
  ]);
  const reset = seed(REPO, "--dry-run", "--reset");
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /force push main to tag baseline/);
  assert.equal(gh(), undefined, "gh was never called");
});

test("the seed script refuses any repo but the configured one, and runs nothing without a config", () => {
  const { seed, gh, dir } = seedEnv();
  for (const args of [["adamTrz/agentflows"], ["adamTrz/agentflows", "--dry-run"], [`${REPO}-copy`, "--reset"]]) {
    const out = seed(...args);
    assert.equal(out.status, 1);
    assert.match(out.stderr, new RegExp(`^Refusing ${args[0]}: the only repo this script writes to is ${REPO}`));
  }
  const bare = join(dir, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  const unfaked = spawnSync(process.execPath, [join(root, "scripts/seed-playground.ts"), REPO, "--remote", bare], { env: { ...process.env, AGENTFLOWS_PLAYGROUND_CONFIG: join(dir, "playground.json") }, encoding: "utf8" });
  assert.match(unfaked.stderr, /--remote is for tests and needs AGENTFLOWS_GH/);
  writeFileSync(join(dir, "playground.json"), "{}");
  assert.match(seed(REPO, "--dry-run").stderr, /has no "repo"/);
  assert.equal(gh(), undefined);
});

test("seeding a local bare repo pushes the refs, files the issues and PRs once, and reset restores them", () => {
  const { dir, seed, gh } = seedEnv();
  const bare = join(dir, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const refs = () => execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], { cwd: bare }).toString().trim().split("\n");

  const first = seed(REPO, "--remote", bare);
  assert.equal(first.status, 0, first.stderr);
  const seeded = refs();
  assert.deepEqual(seeded.map((r) => r.split(" ")[0]).sort(), [
    "refs/heads/main", "refs/heads/seed/fix-duration", "refs/heads/seed/slugify-shortcut",
    "refs/tags/baseline", "refs/tags/baseline-fix-duration", "refs/tags/baseline-slugify-shortcut",
  ]);
  const at = (ref: string) => seeded.find((r) => r.startsWith(`${ref} `))!.split(" ")[1];
  assert.equal(at("refs/heads/main"), at("refs/tags/baseline"));
  const show = (rev: string, file: string) => execFileSync("git", ["show", `${rev}:${file}`], { cwd: bare }).toString();
  assert.equal(show("main", "slugify.js"), readFileSync(join(root, "test/fixtures/playground/slugify.js"), "utf8"));
  assert.match(show("seed/fix-duration", "duration.js"), /hours \* 60 \+ minutes/);

  let state = gh();
  assert.deepEqual(state.labels, ["agentflows-run"]);
  assert.deepEqual(state.issues.map((i: { number: number }) => i.number), [1, 2, 3]);
  assert.deepEqual(state.prs.map((p: { headRefName: string; body: string }) => [p.headRefName, p.body.trim().split("\n").at(-1)]), [
    ["seed/fix-duration", "Fixes #2"],
    ["seed/slugify-shortcut", "Fixes #1"],
  ]);
  const created = state.calls.filter((c: string[]) => c[1] === "create").length;

  const again = seed(REPO, "--remote", bare);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(refs(), seeded, "the rebuilt commits are the same, so nothing moves");
  assert.equal(gh().calls.filter((c: string[]) => c[1] === "create").length, created, "nothing is filed twice");
  assert.doesNotMatch(again.stdout, /pushed|created/);

  const work = join(dir, "work");
  execFileSync("git", ["clone", "-q", bare, work]);
  writeFileSync(join(work, "slugify.js"), "changed\n");
  execFileSync("git", ["commit", "-qam", "drift"], { cwd: work });
  execFileSync("git", ["push", "-q", "origin", "main", "main:flows/run-1"], { cwd: work });
  state = gh();
  state.issues.push({ number: 9, title: "from a run", body: "", state: "open", labels: ["agentflows-run"] });
  writeFileSync(join(dir, "gh.json"), JSON.stringify(state));

  const reset = seed(REPO, "--reset", "--remote", bare);
  assert.equal(reset.status, 0, reset.stderr);
  assert.deepEqual(refs(), seeded, "main is back at baseline and flows/* is gone");
  state = gh();
  assert.deepEqual(state.issues.filter((i: { state: string }) => i.state === "closed").map((i: { number: number }) => i.number), [9]);
});
