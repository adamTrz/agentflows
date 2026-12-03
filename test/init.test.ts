import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { openHome, readConfig } from "../src/home.ts";
import { detect, init, trackerOf } from "../src/init.ts";

const repoDir = new URL("..", import.meta.url).pathname;
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));

/** A git repo whose origin remote is `remote`, if given. */
function fixture(remote?: string) {
  const dir = temp("repo");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "ignore" });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir, stdio: "ignore" });
  return dir;
}
const project = (root: string) => JSON.parse(readFileSync(join(root, ".agentflows", "project.json"), "utf8"));

/** A folder holding a fake `gh`, to put first on PATH. */
function fakeGh() {
  const bin = temp("bin");
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

/** Runs `agentflows init <args>` in `cwd` with `stdin` piped in, CI unset unless given. */
const cli = (args: string[], cwd: string, data: string, { stdin = "", env = {} }: { stdin?: string; env?: Record<string, string> } = {}) =>
  new Promise<{ code: number; out: string }>((done) => {
    const child = execFile(process.execPath, [join(repoDir, "src", "cli.ts"), "init", "--root", data, ...args], { cwd, env: { ...process.env, CI: "", ...env } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
    );
    child.stdin!.end(stdin);
  });

test("detect: a GitHub remote with gh installed is a certain GitHub tracker; ssh remotes become https links", () => {
  const ssh = detect(fixture("git@github.com:o/r.git"), (cmd) => cmd === "gh");
  assert.deepEqual(ssh, { code: "https://github.com/o/r", tracker: { kind: "github", url: "https://github.com/o/r" }, certain: true });
  assert.equal(detect(fixture("https://github.com/o/r.git"), () => false).certain, false);
});

test("detect: an Azure DevOps remote implies its project's boards, certain only with az", () => {
  const https = detect(fixture("https://org@dev.azure.com/org/proj/_git/repo"), (cmd) => cmd === "az");
  assert.deepEqual(https, { code: "https://dev.azure.com/org/proj/_git/repo", tracker: { kind: "azure", url: "https://dev.azure.com/org/proj" }, certain: true });
  assert.equal(detect(fixture("git@ssh.dev.azure.com:v3/org/proj/repo"), () => true).code, "https://dev.azure.com/org/proj/_git/repo");
  assert.deepEqual(trackerOf("https://org.visualstudio.com/proj/_git/repo"), { kind: "azure", url: "https://org.visualstudio.com/proj" });
});

test("detect: a GitLab remote, or none, gives no tracker; a token in the remote never reaches the link", () => {
  assert.deepEqual(detect(fixture("https://oauth2:glpat-secret@gitlab.com/g/r.git"), () => true), { code: "https://gitlab.com/g/r", tracker: null, certain: false });
  assert.deepEqual(detect(fixture(), () => true), { code: "", tracker: null, certain: false });
});

test("init --yes in a repo with a GitHub remote and gh installed writes the GitHub tracker and code link without prompts", async () => {
  const root = fixture("https://x-access-token:ghp_secret@github.com/o/r.git");
  const data = join(temp("home"), "data");
  const { code, out } = await cli(["--yes"], root, data, { env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}` } });
  assert.equal(code, 0, out);
  assert.deepEqual(project(root), { tickets: { kind: "github", url: "https://github.com/o/r" }, code: { url: "https://github.com/o/r" } });
  assert.doesNotMatch(out, /\[/);
  assert.doesNotMatch(readFileSync(join(root, ".agentflows", "project.json"), "utf8"), /secret/);
  assert.deepEqual(readConfig(openHome(data)).knownProjects, [root]);
});

test("init with a GitLab remote writes the code link and asks for the tracker", async () => {
  const root = fixture("git@gitlab.com:g/r.git");
  const data = join(temp("home"), "data");
  const { code, out } = await cli([], root, data, { stdin: "azure\nhttps://dev.azure.com/org/proj\n" });
  assert.equal(code, 0, out);
  assert.match(out, /Cannot tell the ticket tracker from https:\/\/gitlab\.com\/g\/r\./);
  assert.match(out, /Ticket tracker \(none, azure, github\) \[none\]: /);
  assert.deepEqual(project(root), { tickets: { kind: "azure", url: "https://dev.azure.com/org/proj" }, code: { url: "https://gitlab.com/g/r" } });
  assert.deepEqual(readConfig(openHome(data)).knownProjects, [root]);
});

test("init run again shows the current values, a blank answer keeps each one, and an answer changes only its value", async () => {
  const root = fixture("git@gitlab.com:g/r.git");
  const data = join(temp("home"), "data");
  await cli(["--tickets", "github=https://github.com/o/tickets"], root, data, { stdin: "\n" });
  const before = project(root);
  assert.deepEqual(before, { tickets: { kind: "github", url: "https://github.com/o/tickets" }, code: { url: "https://gitlab.com/g/r" } });

  const kept = await cli([], root, data, { stdin: "\n\n\n" });
  assert.equal(kept.code, 0, kept.out);
  assert.match(kept.out, /tickets: github https:\/\/github\.com\/o\/tickets\n {2}code: {4}https:\/\/gitlab\.com\/g\/r\nA blank answer keeps each value\./);
  assert.match(kept.out, /Ticket tracker \(none, azure, github\) \[github\]: \nGitHub repo link for tickets \[https:\/\/github\.com\/o\/tickets\]: \nRepo link \[https:\/\/gitlab\.com\/g\/r\]: \n/);
  assert.deepEqual(project(root), before);

  const changed = await cli([], root, data, { stdin: "\n\nhttps://gitlab.com/g/other\n" });
  assert.equal(changed.code, 0, changed.out);
  assert.deepEqual(project(root), { tickets: before.tickets, code: { url: "https://gitlab.com/g/other" } });
  assert.deepEqual(readConfig(openHome(data)).knownProjects, [root]);
});

test("CI set implies --yes: nothing is asked, and an undetected tracker is none", async () => {
  const root = fixture("https://gitlab.com/g/r.git");
  const data = join(temp("home"), "data");
  const { code, out } = await cli([], root, data, { env: { CI: "true" } });
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /\]: /);
  assert.deepEqual(project(root), { tickets: { kind: "none", url: "" }, code: { url: "https://gitlab.com/g/r" } });
});

test("flags give every answer; a bad tracker or a non-https link is refused and nothing is written", async () => {
  const root = fixture();
  const data = join(temp("home"), "data");
  const bad = await cli(["--yes", "--tickets", "jira"], root, data);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Unknown ticket tracker "jira"\. Pick one of none, azure, github\./);
  const http = await cli(["--yes", "--code", "http://example.com/r"], root, data);
  assert.equal(http.code, 1);
  assert.match(http.out, /The repo link must be an https link/);
  assert.equal(existsSync(join(root, ".agentflows")), false);

  const ok = await cli(["--yes", "--tickets", "none", "--code", "https://example.com/r"], root, data);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(project(root), { tickets: { kind: "none", url: "" }, code: { url: "https://example.com/r" } });
});

test("init outside git, or in the repo that holds the data folder, is refused", async () => {
  const plain = temp("plain");
  const out = await cli(["--yes"], plain, join(temp("home"), "data"));
  assert.equal(out.code, 1);
  assert.match(out.out, /is not in a git repo/);

  const root = fixture();
  mkdirSync(join(root, ".agentflows"));
  await assert.rejects(
    init({ cwd: root, home: openHome(join(root, ".agentflows")), flags: { yes: true }, ask: async (_q, c) => c, log: () => {} }),
    /holds the agentflows data folder/,
  );
});
