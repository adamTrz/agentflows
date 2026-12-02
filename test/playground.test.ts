import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const seedDir = join(root, "test/fixtures/playground-seed");
const script = join(root, "scripts/seed-playground.ts");
const REPO = "fixture_owner/playground";

function sampleRepo() {
  return execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
}

const { NODE_TEST_CONTEXT: _context, ...childEnv } = process.env;
const npmTest = (cwd: string) => spawnSync("npm", ["test"], { cwd, env: childEnv, encoding: "utf8" });

/** Runs the fixture's bug repros and returns the names of the ones that fail. */
function failingRepros(cwd: string) {
  const out = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "repro/*.repro.js"], { cwd, env: childEnv, encoding: "utf8" }).stdout;
  return [...out.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((name) => !name.endsWith(".repro.js"));
}

const SEEDED = ["strips punctuation and trims the ends", "collapses repeated separators into one dash", "adds hours and minutes"];

test("the local fixture is green, and each seeded bug's repro fails", () => {
  const sample = sampleRepo();
  assert.equal(npmTest(sample).status, 0);
  assert.deepEqual(failingRepros(sample).sort(), [...SEEDED].sort());
  assert.match(readFileSync(join(sample, "TICKET.md"), "utf8"), /^# TICKET-1: slugify should strip punctuation and trim dashes\n\nAcceptance:/);
  assert.equal(execFileSync("git", ["log", "--format=%s"], { cwd: sample }).toString().trim(), "fixture baseline");
});

test("the local fixture copies only the template's tracked files", () => {
  const stray = join(root, "test/fixtures/playground/stray.local");
  writeFileSync(stray, "x");
  try {
    assert.ok(!existsSync(join(sampleRepo(), "stray.local")));
  } finally {
    execFileSync("rm", [stray]);
  }
});

test("the seeded PRs: the duration fix fixes its bug, the slugify shortcut misses repeated dashes", () => {
  for (const [pull, bugs] of [["fix-duration", SEEDED.slice(0, 2)], ["slugify-shortcut", SEEDED.slice(1)]] as const) {
    const dir = mkdtempSync(join(tmpdir(), `t3f-${pull}-`));
    cpSync(join(root, "test/fixtures/playground"), dir, { recursive: true });
    cpSync(join(seedDir, "pulls", pull), dir, { recursive: true });
    assert.equal(npmTest(dir).status, 0, pull);
    assert.deepEqual(failingRepros(dir).sort(), [...bugs].sort(), pull);
  }
});

function seedEnv() {
  const dir = mkdtempSync(join(tmpdir(), "t3f-seed-"));
  const config = join(dir, "playground.json");
  writeFileSync(config, JSON.stringify({ repo: REPO }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "fake-gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(root, "test/fake-gh.ts")}" "$@"\n`);
  chmodSync(join(bin, "fake-gh"), 0o755);
  const state = join(dir, "gh.json");
  const { AGENTFLOWS_GH: _, ...clean } = process.env;
  const base = { ...clean, AGENTFLOWS_PLAYGROUND_CONFIG: config, FAKE_GH_STATE: state, FAKE_GH_REPO: REPO };
  const env = { ...base, AGENTFLOWS_GH: join(bin, "fake-gh") };
  const seed = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  const seedWith = (extra: Record<string, string | undefined>, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { env: { ...base, ...extra }, encoding: "utf8" });
  const gh = () => (existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : undefined);
  const bare = (name = "remote.git") => {
    const path = join(dir, name);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", path]);
    return path;
  };
  return { dir, config, state, seed, seedWith, gh, bare };
}

test("the seed dry run lists the testing plan's items in order and touches nothing", () => {
  const { seed, gh, bare } = seedEnv();
  const remote = bare();
  for (const args of [[REPO, "--dry-run", "--remote", remote], [REPO, "--dry-run", "--reset", "--remote", remote]]) {
    const out = seed(...args);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^Dry run, nothing is read or written/);
  }
  assert.deepEqual(seed(REPO, "--dry-run", "--remote", remote).stdout.trim().split("\n").slice(1), [
    `- branch main from test/fixtures/playground, tag baseline, in ${REPO}`,
    "- issue: slugify should strip punctuation and trim dashes",
    "- issue: Durations with hours and minutes are parsed wrong",
    "- issue: Support localized slugs",
    "- pull request from seed/fix-duration (tag baseline-fix-duration) into main: Add minutes to hours in parseDuration",
    "- pull request from seed/slugify-shortcut (tag baseline-slugify-shortcut) into main: Strip punctuation in slugify",
    "- label agentflows-run",
  ]);
  assert.equal(gh(), undefined, "gh was never called");
  assert.equal(execFileSync("git", ["for-each-ref"], { cwd: remote }).toString(), "", "nothing was pushed");
});

test("the seed script refuses every target but the playground or a local repo with a stand-in gh", () => {
  const { dir, config, seed, seedWith, gh, bare } = seedEnv();
  const remote = bare();
  const refused = (out: ReturnType<typeof seed>, message: RegExp) => {
    assert.equal(out.status, 1, out.stdout);
    assert.match(out.stderr, message);
  };
  for (const args of [["adamTrz/agentflows"], ["adamTrz/agentflows", "--dry-run"], [`${REPO}-copy`, "--reset", "--remote", remote]]) {
    refused(seed(...args), new RegExp(`^Refusing ${args[0]}: the only repo this script writes to is ${REPO}`));
  }
  refused(seed(REPO, "--dry-run"), /^Refusing fixture_owner\/playground: GitHub writes go only to adamTrz\/agentflows-playground/);
  refused(seedWith({}, REPO, "--remote", remote), /--remote is for tests and needs AGENTFLOWS_GH/);
  refused(seedWith({ AGENTFLOWS_GH: "gh" }, REPO, "--remote", remote), /--remote is for tests and needs AGENTFLOWS_GH/);
  refused(seedWith({ AGENTFLOWS_GH: "/opt/homebrew/bin/gh" }, REPO, "--remote", remote), /--remote is for tests and needs AGENTFLOWS_GH/);
  refused(seed(REPO, "--remote", join(dir, "missing.git")), /--remote must be a local repo folder/);
  refused(seed(REPO, "--force"), /^Unknown option --force/);

  writeFileSync(config, JSON.stringify({ repo: "adamTrz/agentflows-playground" }));
  refused(seed("adamTrz/agentflows-playground", "--dry-run"), /^AGENTFLOWS_GH is only for tests with --remote/);
  writeFileSync(config, "{}");
  refused(seed(REPO, "--dry-run", "--remote", remote), /has no "repo"/);
  refused(seedWith({ AGENTFLOWS_PLAYGROUND_CONFIG: join(dir, "absent.json") }, REPO, "--dry-run"), /^No playground config at .*absent\.json/);
  assert.equal(gh(), undefined, "gh was never called");
  assert.equal(execFileSync("git", ["for-each-ref"], { cwd: remote }).toString(), "", "nothing was pushed");
});

test("seeding a local bare repo pushes the refs, files the issues and PRs once, and reset restores them", () => {
  const { dir, state: stateFile, seed, gh, bare } = seedEnv();
  const remote = bare();
  const refs = () => execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], { cwd: remote }).toString().trim().split("\n");

  const first = seed(REPO, "--remote", remote);
  assert.equal(first.status, 0, first.stderr);
  const seeded = refs();
  assert.deepEqual(seeded.map((r) => r.split(" ")[0]).sort(), [
    "refs/heads/main", "refs/heads/seed/fix-duration", "refs/heads/seed/slugify-shortcut",
    "refs/tags/baseline", "refs/tags/baseline-fix-duration", "refs/tags/baseline-slugify-shortcut",
  ]);
  const at = (ref: string) => seeded.find((r) => r.startsWith(`${ref} `))!.split(" ")[1];
  assert.equal(at("refs/heads/main"), at("refs/tags/baseline"));
  const show = (rev: string, file: string) => execFileSync("git", ["show", `${rev}:${file}`], { cwd: remote }).toString();
  assert.equal(show("main", "slugify.js"), readFileSync(join(root, "test/fixtures/playground/slugify.js"), "utf8"));
  assert.match(show("seed/fix-duration", "duration.js"), /hours \* 60 \+ minutes/);

  let state = gh();
  assert.deepEqual(state.labels, ["agentflows-run"]);
  assert.deepEqual(state.issues.map((i: { number: number }) => i.number), [1, 2, 3]);
  assert.deepEqual(state.prs.map((p: { headRefName: string; body: string }) => [p.headRefName, p.body.trim().split("\n").at(-1)]), [
    ["seed/fix-duration", "Fixes #2"],
    ["seed/slugify-shortcut", "Fixes #1"],
  ]);
  assert.ok(state.calls.every((c: string[]) => c[c.indexOf("-R") + 1] === REPO), "every gh call names the repo");
  const created = state.calls.filter((c: string[]) => c[1] === "create").length;

  const again = seed(REPO, "--remote", remote);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(refs(), seeded, "the rebuilt commits are the same, so nothing moves");
  assert.equal(gh().calls.filter((c: string[]) => c[1] === "create").length, created, "nothing is filed twice");
  assert.doesNotMatch(again.stdout, /pushed|created/);

  const work = join(dir, "work");
  execFileSync("git", ["clone", "-q", remote, work]);
  writeFileSync(join(work, "slugify.js"), "changed\n");
  execFileSync("git", ["commit", "-qam", "drift"], { cwd: work });
  execFileSync("git", ["push", "-q", "origin", "main", "main:flows/run-1"], { cwd: work });
  state = gh();
  state.issues.push({ number: 9, title: "from a run", body: "", state: "open", labels: ["agentflows-run"] });
  state.prs.push({ number: 10, title: "from a run", body: "", state: "open", labels: ["agentflows-run"], headRefName: "flows/run-1" });
  writeFileSync(stateFile, JSON.stringify(state));

  const reset = seed(REPO, "--reset", "--remote", remote);
  assert.equal(reset.status, 0, reset.stderr);
  assert.deepEqual(refs(), seeded, "main is back at baseline and flows/* is gone");
  state = gh();
  const states = (items: { number: number; state: string }[]) => items.map((i) => `${i.number} ${i.state}`);
  assert.deepEqual(states(state.issues), ["1 open", "2 open", "3 open", "9 closed"]);
  assert.deepEqual(states(state.prs), ["4 open", "5 open", "10 closed"], "only the labelled PR is closed");
});

test("seeding stops before any write when main already holds other history", () => {
  const { dir, seed, gh, bare } = seedEnv();
  const remote = bare();
  const work = join(dir, "work");
  execFileSync("git", ["clone", "-q", remote, work]);
  writeFileSync(join(work, "README.md"), "someone else's\n");
  execFileSync("git", ["add", "-A"], { cwd: work });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: work });
  execFileSync("git", ["push", "-q", "origin", "main"], { cwd: work });
  const before = execFileSync("git", ["for-each-ref"], { cwd: remote }).toString();

  const out = seed(REPO, "--remote", remote);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /^Nothing written: refs\/heads\/main is at \w+, not the seed commit\. Run --reset, or seed an empty repo\./);
  assert.equal(execFileSync("git", ["for-each-ref"], { cwd: remote }).toString(), before);
  assert.equal(gh(), undefined, "gh was never called");
});

test("reset on a repo with no tags pushes the seed refs from the template", () => {
  const { seed, bare } = seedEnv();
  const remote = bare();
  const out = seed(REPO, "--reset", "--remote", remote);
  assert.equal(out.status, 0, out.stderr);
  const names = execFileSync("git", ["for-each-ref", "--format=%(refname)"], { cwd: remote }).toString().trim().split("\n").sort();
  assert.deepEqual(names, ["refs/heads/main", "refs/heads/seed/fix-duration", "refs/heads/seed/slugify-shortcut", "refs/tags/baseline", "refs/tags/baseline-fix-duration", "refs/tags/baseline-slugify-shortcut"]);
});
