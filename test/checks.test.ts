import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { CHECKS_EXIT, fromCommit, fromPrChecks, type Gh, loginHint, readChecks, renderChecks, repoOf, summarize, targetOf } from "../src/checks.ts";
import { hostKind, hostLabel } from "../src/model/host.ts";

// Recorded gh output, see test/fixtures/checks/README.md.
const dir = new URL("fixtures/checks/", import.meta.url).pathname;
const text = (name: string) => readFileSync(join(dir, name), "utf8");
const json = (name: string) => JSON.parse(text(name));
const jsonl = (name: string) => text(name).split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("a PR's checks: passing, failing, pending and skipped-only each give one state and its exit code", () => {
  const cases = [
    ["pr-passing.json", "passing", 0],
    ["pr-failing.json", "failing", 1],
    ["pr-pending.json", "pending", 2],
    ["pr-skipped-only.json", "passing", 0],
  ] as const;
  for (const [file, state, code] of cases) {
    const result = summarize(fromPrChecks(json(file)));
    assert.equal(result.state, state, file);
    assert.equal(CHECKS_EXIT[result.state], code, file);
  }
  assert.equal(summarize([]).state, "none");
  assert.equal(CHECKS_EXIT.none, 3);
  assert.equal(CHECKS_EXIT.error, CHECKS_EXIT.none, "error shares none's code; stdout tells them apart");
});

test("the printed answer is the state line, then each failing, then each pending check with its state and link", () => {
  assert.equal(renderChecks(summarize(fromPrChecks(json("pr-passing.json")))), "checks: passing");
  assert.equal(renderChecks(summarize(fromPrChecks(json("pr-failing.json")))), "checks: failing\nreview\tfailure\thttps://github.com/adamTrz/agentflows/actions/runs/47801992435/job/146570120798");
  assert.equal(renderChecks(summarize(fromPrChecks(json("pr-pending.json")))), "checks: pending\nreview\tin_progress\thttps://github.com/adamTrz/agentflows/actions/runs/48037952393/job/147379575928");
  const mixed = summarize(fromPrChecks([...json("pr-pending.json"), ...json("pr-failing.json")]));
  assert.deepEqual(renderChecks(mixed).split("\n").map((l) => l.split("\t").slice(0, 2).join(" ")), ["checks: failing", "review failure", "review in_progress"]);
  assert.equal(renderChecks(summarize([])), "checks: none");
});

test("a cancelled check fails, and a bucket gh adds later counts as pending, never as passing", () => {
  assert.equal(summarize(fromPrChecks([{ name: "a", state: "CANCELLED", bucket: "cancel" }])).state, "failing");
  assert.equal(summarize(fromPrChecks([{ name: "a", state: "WEIRD", bucket: "new-bucket" }])).state, "pending");
});

test("a commit's check runs and statuses: skipped runs pass, a run in progress is pending, a failed status fails", () => {
  const empty = json("commit-status-empty.json");
  assert.equal(empty.state, "pending", "the recorded combined status says pending with no statuses");
  assert.equal(summarize(fromCommit(jsonl("commit-runs-passing.jsonl"), empty)).state, "passing");
  assert.equal(summarize(fromCommit(jsonl("commit-runs-pending.jsonl"), empty)).state, "pending");
  assert.equal(summarize(fromCommit(jsonl("commit-runs-failing.jsonl"), empty)).state, "failing");
  assert.equal(summarize(fromCommit([], empty)).state, "none");
  const statuses = summarize(fromCommit([], json("commit-status-hand-made.json")));
  assert.equal(statuses.state, "failing");
  assert.equal(renderChecks(statuses), "checks: failing\nci/legacy\tfailure\thttps://ci.invalid/build/1");
  for (const conclusion of ["neutral", "skipped"]) assert.equal(summarize(fromCommit([{ name: "x", status: "completed", conclusion }], null)).state, "passing", conclusion);
  for (const conclusion of ["cancelled", "timed_out", "action_required", "stale", "startup_failure"]) assert.equal(summarize(fromCommit([{ name: "x", status: "completed", conclusion }], null)).state, "failing", conclusion);
  for (const status of ["queued", "in_progress", "waiting", "requested", "pending"]) assert.equal(summarize(fromCommit([{ name: "x", status, conclusion: null }], null)).state, "pending", status);
});

test("the target is a PR by number or link, else a branch or SHA; anything that could pass as a flag is refused", () => {
  assert.deepEqual(targetOf("12"), { kind: "pr", pr: "12" });
  assert.deepEqual(targetOf("#12"), { kind: "pr", pr: "12" });
  assert.deepEqual(targetOf("https://github.com/o/r/pull/12"), { kind: "pr", pr: "https://github.com/o/r/pull/12", host: "github.com" });
  assert.deepEqual(targetOf("https://GHE.example.com/o/r/pull/12/checks"), { kind: "pr", pr: "https://GHE.example.com/o/r/pull/12/checks", host: "ghe.example.com" });
  assert.deepEqual(targetOf("t3/some-branch"), { kind: "ref", ref: "t3/some-branch" });
  assert.deepEqual(targetOf("a1f0781f44e3f4b4d93d4007907236a37bccfb61"), { kind: "ref", ref: "a1f0781f44e3f4b4d93d4007907236a37bccfb61" });
  for (const bad of ["", "--repo=x", "-R", "a b", "a..b", "x\n12"]) assert.throws(() => targetOf(bad), /Not a PR number, PR link, branch or SHA/, JSON.stringify(bad));
});

test("the repo comes from the origin link on github.com or a GitHub Enterprise host; other hosts are not GitHub", () => {
  assert.deepEqual(repoOf("https://github.com/adamTrz/agentflows"), { host: "github.com", owner: "adamTrz", name: "agentflows" });
  assert.deepEqual(repoOf("https://github.com/adamTrz/agentflows.git"), { host: "github.com", owner: "adamTrz", name: "agentflows" });
  assert.deepEqual(repoOf("https://GHE.Example.com/team/app"), { host: "ghe.example.com", owner: "team", name: "app" });
  assert.equal(repoOf("https://dev.azure.com/org/project/_git/repo"), null);
  assert.equal(repoOf("https://gitlab.com/group/repo"), null);
  assert.deepEqual(repoOf("https://acme.ghe.com/o/r"), { host: "acme.ghe.com", owner: "o", name: "r" });
  // Any host the table doesn't list counts as GitHub Enterprise, unchecked: a self-hosted Gitea too.
  assert.deepEqual([hostKind("acme.ghe.com"), hostKind("gitea.example.com")], ["github-enterprise", "github-enterprise"]);
  assert.equal(repoOf("https://org.visualstudio.com/proj/_git/repo"), null);
  assert.equal(repoOf(""), null);
});

/** A gh that answers from recorded output and keeps every call. */
const fakeGh = (answers: Record<string, { code?: number; stdout?: string; stderr?: string }>) => {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    const key = Object.keys(answers).find((k) => args.join(" ").includes(k));
    const a = key ? answers[key] : { code: 1, stderr: `unexpected gh ${args.join(" ")}` };
    return { code: a.code ?? 0, stdout: a.stdout ?? "", stderr: a.stderr ?? "" };
  };
  return { gh, calls };
};
const ghe = { host: "ghe.example.com", owner: "team", name: "app" };

test("a PR number reads gh pr checks on the origin's repo and host; a PR link reads its own repo", async () => {
  const { gh, calls } = fakeGh({ "pr checks": { stdout: text("pr-failing.json") } });
  assert.equal((await readChecks(targetOf("#111"), ghe, gh)).state, "failing");
  assert.equal((await readChecks(targetOf("https://github.com/adamTrz/agentflows/pull/111"), null, gh)).state, "failing");
  assert.deepEqual(calls, [
    ["pr", "checks", "111", "-R", "ghe.example.com/team/app", "--json", "name,state,bucket,link"],
    ["pr", "checks", "https://github.com/adamTrz/agentflows/pull/111", "--json", "name,state,bucket,link"],
  ]);
  await assert.rejects(readChecks(targetOf("111"), null, gh), /No GitHub repo/);
});

test("a PR with no checks configured is none; any other gh failure is an error", async () => {
  const none = fakeGh({ "pr checks": { code: 1, stderr: text("pr-none.stderr.txt") } });
  assert.deepEqual(await readChecks(targetOf("158"), ghe, none.gh), { state: "none", checks: [] });
  const missing = fakeGh({ "pr checks": { code: 1, stderr: "GraphQL: Could not resolve to a PullRequest with the number of 99999. (repository.pullRequest)\n" } });
  await assert.rejects(readChecks(targetOf("99999"), ghe, missing.gh), /gh pr checks 99999 failed: GraphQL: Could not resolve/);
});

test("on a GitHub Enterprise host, only a login error says to run gh auth login, not a not-found", async () => {
  const login = ["To get started with GitHub CLI, please run:  gh auth login", "HTTP 401: Bad credentials", "HTTP 403: Resource not accessible by personal access token", "You are not logged in to any GitHub hosts."];
  const other = ["gh: No commit found for the referenced branch (HTTP 422)", "GraphQL: Could not resolve to a PullRequest with the number of 99999."];
  for (const m of login) assert.match(loginHint("ghe.example.com", m), /gh auth login --hostname ghe\.example\.com/, m);
  for (const m of [...login, ...other]) assert.equal(loginHint("github.com", m), "", `github.com: ${m}`);
  for (const m of other) assert.equal(loginHint("ghe.example.com", m), "", m);
  // readChecks appends the hint for the host it read from: the origin's for a branch, the link's own for a PR link.
  const notFound = fakeGh({ "/check-runs": { code: 1, stderr: `${other[0]}\n` } });
  await assert.rejects(readChecks(targetOf("nope"), ghe, notFound.gh), (e: Error) => e.message.endsWith(`failed: ${other[0]}`));
  const loggedOut = fakeGh({ "/check-runs": { code: 4, stderr: `${login[0]}\n` } });
  await assert.rejects(readChecks(targetOf("main"), ghe, loggedOut.gh), (e: Error) => e.message.endsWith(`${login[0]}${loginHint("ghe.example.com", login[0])}`));
  const badToken = fakeGh({ "pr checks": { code: 1, stderr: `${login[1]}\n` } });
  await assert.rejects(readChecks(targetOf("https://ghe.example.com/team/app/pull/1"), null, badToken.gh), (e: Error) => e.message.endsWith(`${login[1]}${loginHint("ghe.example.com", login[1])}`));
});

test("a branch reads its head commit's check runs and status on the origin's host, read only", async () => {
  const { gh, calls } = fakeGh({ "/check-runs": { stdout: text("commit-runs-pending.jsonl") }, "/status": { stdout: text("commit-status-empty.json") } });
  const result = await readChecks(targetOf("t3/some-branch"), ghe, gh);
  assert.equal(result.state, "pending");
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.slice(0, 3), ["api", "--hostname", "ghe.example.com"]);
    assert.ok(!call.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)$/.test(a)), `a GET with no body: ${call.join(" ")}`);
  }
  assert.ok(calls[0].at(-1)!.startsWith("repos/team/app/commits/t3%2Fsome-branch/check-runs?"));
  assert.ok(calls[1].at(-1)!.startsWith("repos/team/app/commits/t3%2Fsome-branch/status?"));
  const failing = fakeGh({ "/check-runs": { code: 1, stderr: "gh: No commit found for SHA: nope (HTTP 422)\n" } });
  await assert.rejects(readChecks(targetOf("nope"), ghe, failing.gh), /reading the check runs of nope failed: gh: No commit found/);
  await assert.rejects(readChecks(targetOf("main"), null, gh), /No GitHub repo/);
});

// #155 on a GHE host, end to end through the CLI: a project whose origin is a GHE clone, and the `gh` stub #154 prescribes when no
// GHE instance is at hand (test/fake-gh-checks.ts), which answers only for that host and records the host and repo of every call.
test("on a GitHub Enterprise origin, checks reads that host and repo through gh, and a gh not logged in there says how to fix it", async () => {
  const project = mkdtempSync(join(tmpdir(), "flows-ghe-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", "git@ghe.example.com:team/app.git"], { cwd: project, stdio: "ignore" });
  const bin = mkdtempSync(join(tmpdir(), "flows-gh-bin-"));
  const repoRoot = new URL("..", import.meta.url).pathname;
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(repoRoot, "test", "fake-gh-checks.ts")}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const calls = join(bin, "calls.jsonl");
  const checks = (args: string[], host = "ghe.example.com") =>
    new Promise<{ code: number; stdout: string; stderr: string }>((done) =>
      execFile(process.execPath, [join(repoRoot, "src", "cli.ts"), "checks", ...args, "--project", project], { env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_GH_CALLS: calls, FAKE_GH_HOST: host } }, (err, stdout, stderr) =>
        done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );

  const pr = await checks(["111"]);
  assert.equal(pr.code, CHECKS_EXIT.failing, pr.stderr);
  assert.match(pr.stdout, /^checks: failing\nreview\tfailure\t/);
  const branch = await checks(["t3/some-branch"]);
  assert.equal(branch.code, CHECKS_EXIT.pending, branch.stderr);
  assert.match(branch.stdout, /^checks: pending\n/);
  const link = await checks(["https://ghe.example.com/team/app/pull/111"]);
  assert.equal(link.code, CHECKS_EXIT.failing, link.stderr);
  const recorded = readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // The exact argv the CLI handed gh, so the contract is pinned, not the stub's own reading of it.
  const api = ["api", "--hostname", "ghe.example.com", "-H", "Accept: application/vnd.github+json"];
  const commit = "repos/team/app/commits/t3%2Fsome-branch";
  assert.deepEqual(recorded.map((c) => c.args), [
    ["pr", "checks", "111", "-R", "ghe.example.com/team/app", "--json", "name,state,bucket,link"],
    [...api, "--paginate", "--jq", ".check_runs[] | {name, status, conclusion, html_url}", `${commit}/check-runs?per_page=100`],
    [...api, "--jq", "{state, statuses: [.statuses[] | {context, state, target_url}]}", `${commit}/status?per_page=100`],
    ["pr", "checks", "https://ghe.example.com/team/app/pull/111", "--json", "name,state,bucket,link"],
  ]);

  const loggedOut = await checks(["111"], "github.com");
  assert.equal(loggedOut.code, CHECKS_EXIT.error);
  assert.equal(loggedOut.stdout, "", "no checks: line on error");
  assert.match(loggedOut.stderr, /gh pr checks 111 failed: HTTP 401: Bad credentials/);
  assert.ok(loggedOut.stderr.includes(loginHint("ghe.example.com", "HTTP 401: Bad credentials")), loggedOut.stderr);
});

test("the settings page names a host GitHub Enterprise only when something says it is GitHub (#154)", () => {
  assert.equal(hostLabel("github.com"), "GitHub");
  assert.equal(hostLabel("acme.ghe.com"), "GitHub Enterprise (acme.ghe.com)");
  assert.equal(hostLabel("ghe.example.com", "github"), "GitHub Enterprise (ghe.example.com)");
  assert.equal(hostLabel("ghe.example.com", "none"), "ghe.example.com");
  assert.equal(hostLabel("dev.azure.com", "github"), "Azure DevOps");
  assert.equal(hostLabel("gitlab.com", "github"), "gitlab.com");
  assert.equal(hostLabel("gitlab.example.com", "azure"), "gitlab.example.com");
});
