import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { openHome, readConfig, remoteLink, withoutCredentials } from "../src/home.ts";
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
  const ssh = detect(fixture("git@github.com:o/r.git"), { has: (cmd) => cmd === "gh" });
  assert.deepEqual(ssh, { code: "https://github.com/o/r", tracker: { kind: "github", url: "https://github.com/o/r" }, certain: true });
  assert.equal(detect(fixture("https://github.com/o/r.git"), { has: () => false }).certain, false);
});

test("detect: an Azure DevOps remote implies its project's boards, certain only with az", () => {
  const https = detect(fixture("https://org@dev.azure.com/org/proj/_git/repo"), { has: (cmd) => cmd === "az" });
  assert.deepEqual(https, { code: "https://dev.azure.com/org/proj/_git/repo", tracker: { kind: "azure", url: "https://dev.azure.com/org/proj" }, certain: true });
  assert.equal(detect(fixture("git@ssh.dev.azure.com:v3/org/proj/repo"), { has: () => true }).code, "https://dev.azure.com/org/proj/_git/repo");
  assert.deepEqual(trackerOf("https://org.visualstudio.com/proj/_git/repo"), { kind: "azure", url: "https://org.visualstudio.com/proj" });
});

test("detect: a GitLab remote, or none, gives no tracker; a token in the remote never reaches the link", () => {
  assert.deepEqual(detect(fixture("https://oauth2:glpat-secret@gitlab.com/g/r.git"), { has: () => true }), { code: "https://gitlab.com/g/r", tracker: null, certain: false });
  assert.deepEqual(detect(fixture(), { has: () => true }), { code: "", tracker: null, certain: false });
});

test("detect: a GitHub Enterprise remote implies GitHub Issues on that host, certain only when gh is logged in to it (#154)", () => {
  for (const [remote, code, host] of [
    ["https://ghe.example.com/o/r", "https://ghe.example.com/o/r", "ghe.example.com"],
    ["git@ghe.example.com:o/r.git", "https://ghe.example.com/o/r", "ghe.example.com"],
    ["ssh://git@ghe.example.com:2222/o/r.git", "https://ghe.example.com/o/r", "ghe.example.com"],
  ]) {
    const asked: string[] = [];
    const yes = detect(fixture(remote), { has: () => false, loggedIn: (h) => (asked.push(h), true) });
    assert.deepEqual(yes, { code, tracker: { kind: "github", url: code }, certain: true, host }, remote);
    assert.deepEqual(asked, [host], `${remote}: gh auth status is asked about the remote's host`);
    assert.equal(detect(fixture(remote), { has: () => true, loggedIn: () => false }).certain, false, `${remote}: gh on PATH is not enough`);
  }
});

test("detect: a `*.ghe.com` remote is GitHub on that host, certain when gh is installed, with no login check (#154)", () => {
  for (const remote of ["https://acme.ghe.com/o/r", "git@acme.ghe.com:o/r.git"]) {
    const asked: string[] = [];
    const found = detect(fixture(remote), { has: (cmd) => cmd === "gh", loggedIn: (h) => (asked.push(h), false) });
    assert.deepEqual(found, { code: "https://acme.ghe.com/o/r", tracker: { kind: "github", url: "https://acme.ghe.com/o/r" }, certain: true }, remote);
    assert.deepEqual(asked, [], `${remote}: the host table already knows it is GitHub`);
    assert.equal(detect(fixture(remote), { has: () => false }).certain, false, `${remote}: certain only with gh installed`);
  }
});

/** A folder holding a fake `gh` whose `auth status` (or `auth <sub>`) fails, as when gh is not logged in to the host. */
function loggedOutGh(sub = "status") {
  const bin = temp("bin");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$1 $2" = "auth ${sub}" ] && echo "no oauth token found for $4" >&2 && exit 1\nexit 0\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

test("init --yes on a GitHub Enterprise clone writes its GitHub tracker when gh is logged in, and says why it asks when not (#154)", async () => {
  const root = fixture("git@ghe.example.com:o/r.git");
  const data = join(temp("home"), "data");
  const yes = await cli(["--yes"], root, data, { env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}` } });
  assert.equal(yes.code, 0, yes.out);
  assert.deepEqual(project(root), { tickets: { kind: "github", url: "https://ghe.example.com/o/r" }, code: { url: "https://ghe.example.com/o/r" } });

  const other = fixture("https://git.example.org/o/r");
  const no = await cli([], other, data, { stdin: "\n\n\n", env: { PATH: `${loggedOutGh()}${delimiter}${process.env.PATH}` } });
  assert.equal(no.code, 0, no.out);
  assert.match(no.out, /may be GitHub Enterprise on git\.example\.org, but gh is not logged in to it \(gh auth login --hostname git\.example\.org\)/);
  assert.match(no.out, /Ticket tracker \(none, azure, github\) \[github\]: /);
  assert.match(no.out, /GitHub repo link for tickets \[https:\/\/git\.example\.org\/o\/r\]: /);
  assert.deepEqual(project(other), { tickets: { kind: "github", url: "https://git.example.org/o/r" }, code: { url: "https://git.example.org/o/r" } });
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

test("init asks for the tracker outright, saying what each needs, even when the remote makes it certain (#511)", async () => {
  const root = fixture("https://github.com/o/r.git");
  const data = join(temp("home"), "data");
  const { code, out } = await cli([], root, data, { stdin: "\n", env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}` } });
  assert.equal(code, 0, out);
  assert.match(out, /Which ticket tracker do this project's flows use\?\n {2}none {4}no ticket tracker; .*\n {2}azure {3}Azure Boards: needs AZURE_DEVOPS_EXT_PAT in the shell that starts serve, and the Azure DevOps org and project link\n {2}github {2}GitHub Issues: needs gh signed in to the repo's host \(gh auth login\)\n/);
  assert.match(out, /Ticket tracker \(none, azure, github\) \[github\]: /);
  assert.doesNotMatch(out, /link for tickets/, "a certain tracker's link is not asked");
  assert.match(out, /GitHub Issues is set up\.\n/);
  assert.deepEqual(project(root), { tickets: { kind: "github", url: "https://github.com/o/r" }, code: { url: "https://github.com/o/r" } });
});

test("init writes the tracker it lacks something for, then names what is still needed; --yes and --tickets skip the question (#511)", async () => {
  const root = fixture("https://github.com/o/r.git");
  const data = join(temp("home"), "data");
  const azure = await cli([], root, data, { stdin: "azure\nhttps://dev.azure.com/org/proj\n", env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}`, AZURE_DEVOPS_EXT_PAT: "" } });
  assert.equal(azure.code, 0, azure.out);
  assert.match(azure.out, /Azure Boards still needs, before serve starts on this project:\n {2}AZURE_DEVOPS_EXT_PAT is not set: export AZURE_DEVOPS_EXT_PAT=<.*> in the shell that starts serve/);
  assert.equal(project(root).tickets.kind, "azure");

  const other = fixture("https://github.com/o/r.git");
  const signedOut = await cli(["--tickets", "github"], other, data, { stdin: "\n", env: { PATH: `${loggedOutGh("token")}${delimiter}${process.env.PATH}`, GH_TOKEN: "" } });
  assert.equal(signedOut.code, 0, signedOut.out);
  assert.doesNotMatch(signedOut.out, /Which ticket tracker/);
  assert.match(signedOut.out, /GitHub Issues still needs, before serve starts on this project:\n {2}gh is not signed in to github\.com: gh auth login --hostname github\.com/);

  const yes = await cli(["--yes"], fixture("https://github.com/o/r.git"), data, { env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}` } });
  assert.doesNotMatch(yes.out, /Which ticket tracker|\]: /);
});

test("init answering none writes the none tracker with no link and names nothing still needed (#511)", async () => {
  const root = fixture("https://github.com/o/r.git");
  const data = join(temp("home"), "data");
  const { code, out } = await cli([], root, data, { stdin: "none\n\n", env: { PATH: `${fakeGh()}${delimiter}${process.env.PATH}` } });
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /link for tickets|still needs|is set up/);
  assert.deepEqual(project(root), { tickets: { kind: "none", url: "" }, code: { url: "https://github.com/o/r" } });
});

test("init lists a gh check that couldn't run apart from what stops serve (#511)", async () => {
  const root = fixture("https://github.com/o/r.git");
  const lines: string[] = [];
  await init({ cwd: root, dataDir: join(temp("home"), "data"), flags: { tickets: "github" }, ask: async (_q, current) => current, log: (l) => lines.push(l), probes: { has: () => true }, setup: { ghSignedIn: () => "unknown" } });
  const out = lines.join("\n");
  assert.match(out, /Could not check everything GitHub Issues needs:\n {2}gh auth token --hostname github\.com failed/);
  assert.doesNotMatch(out, /before serve starts|is set up/);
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
  assert.equal(existsSync(data), false);

  const ok = await cli(["--yes", "--tickets", "none", "--code", "https://example.com/r"], root, data);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(project(root), { tickets: { kind: "none", url: "" }, code: { url: "https://example.com/r" } });
});

test("init outside git, or in the repo that holds the data folder, is refused", async () => {
  const plain = temp("plain");
  const data = join(temp("home"), "data");
  const out = await cli(["--yes"], plain, data);
  assert.equal(out.code, 1);
  assert.match(out.out, /is not in a git repo/);
  assert.equal(existsSync(data), false);

  const root = fixture();
  mkdirSync(join(root, ".agentflows"));
  await assert.rejects(
    init({ cwd: root, dataDir: join(root, ".agentflows"), flags: { yes: true }, ask: async (_q, c) => c, log: () => {} }),
    /holds the agentflows data folder/,
  );
});

test("withoutCredentials fails closed: a link that does not parse, or parses with the token in its path, loses everything up to its last @", () => {
  assert.equal(withoutCredentials("https://user:tok@github.com:abc/o/r"), "https://github.com:abc/o/r");
  assert.equal(withoutCredentials("https://u:12/k@github.com/o/r"), "https://github.com/o/r");
  assert.equal(withoutCredentials("https://u:a#b@github.com/o/r"), "https://github.com/o/r");
  assert.equal(withoutCredentials("https://github.com/o/r"), "https://github.com/o/r");
});

test("remote links: vs-ssh Azure, ssh:// and trailing slashes map to the repo's https page", () => {
  assert.equal(remoteLink("git@vs-ssh.visualstudio.com:v3/org/proj/repo"), "https://dev.azure.com/org/proj/_git/repo");
  assert.equal(remoteLink("ssh://git@gitlab.example.com:2222/g/r.git"), "https://gitlab.example.com/g/r");
  assert.equal(remoteLink("https://github.com/o/r/"), "https://github.com/o/r");
  assert.deepEqual(trackerOf(remoteLink("https://github.com/o/r.git/")), { kind: "github", url: "https://github.com/o/r" });
});

test("init with a remote URL that does not parse keeps its token out of project.json and the output", async () => {
  const root = fixture("https://user:tok@github.com:abc/o/r");
  assert.doesNotMatch(detect(root, { has: () => true }).code, /tok/);
  const data = join(temp("home"), "data");
  const { code, out } = await cli(["--yes"], root, data);
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /tok/);
  assert.doesNotMatch(readFileSync(join(root, ".agentflows", "project.json"), "utf8"), /tok/);
});

test("a rerun over a partial project.json treats missing fields as unset; one that does not parse is named", async () => {
  const root = fixture("https://gitlab.com/g/r.git");
  const data = join(temp("home"), "data");
  mkdirSync(join(root, ".agentflows"));
  for (const partial of ["{}", '{"code":{"url":"https://gitlab.com/g/x"}}', '{"tickets":{"kind":"none"}}']) {
    writeFileSync(join(root, ".agentflows", "project.json"), partial);
    const { code, out } = await cli(["--yes"], root, data);
    assert.equal(code, 0, out);
    assert.match(out, /Keeping these values, except what flags change\./);
    assert.equal(project(root).tickets.kind, "none");
  }
  assert.equal(project(root).code.url, "https://gitlab.com/g/r");
  writeFileSync(join(root, ".agentflows", "project.json"), "{ broken");
  const bad = await cli(["--yes"], root, data);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /project\.json is not valid JSON/);
});

test("azure or github needs a tracker link: refused under --yes, asked again interactively", async () => {
  const root = fixture("https://github.com/o/r.git");
  const data = join(temp("home"), "data");
  const ci = await cli(["--yes", "--tickets", "azure"], root, data);
  assert.equal(ci.code, 1);
  assert.match(ci.out, /The ticket tracker link is needed for azure\. Pass --tickets azure=<url>\./);
  assert.equal(existsSync(join(root, ".agentflows")), false);

  const gitlab = fixture("https://gitlab.com/g/r.git");
  const asked = await cli([], gitlab, data, { stdin: "Azure\n\nhttps://dev.azure.com/org/proj\n\n" });
  assert.equal(asked.code, 0, asked.out);
  assert.match(asked.out, /link for tickets \(needed for azure\): /);
  assert.deepEqual(project(gitlab).tickets, { kind: "azure", url: "https://dev.azure.com/org/proj" });
});

test("CI that says false, in any case, still asks; CI true says what it chose", async () => {
  const data = join(temp("home"), "data");
  const asked = await cli([], fixture("https://gitlab.com/g/r.git"), data, { stdin: "github\nhttps://github.com/o/t\n", env: { CI: "FALSE" } });
  assert.equal(asked.code, 0, asked.out);
  assert.match(asked.out, /Ticket tracker \(none, azure, github\) \[none\]: /);
  const chose = await cli([], fixture("https://gitlab.com/g/r.git"), data, { env: { CI: "1" } });
  assert.match(chose.out, /Cannot tell the ticket tracker from https:\/\/gitlab\.com\/g\/r; using none\./);
});

test("a link with no scheme and a token is refused, and the token is not printed", async () => {
  const root = fixture();
  const data = join(temp("home"), "data");
  for (const args of [["--code", "user:tok@github.com/o/r"], ["--tickets", "github=user:tok@github.com/o/r"]]) {
    const { code, out } = await cli(["--yes", ...args], root, data);
    assert.equal(code, 1);
    assert.match(out, /must be an https link/);
    assert.doesNotMatch(out, /tok/);
  }
  assert.equal(existsSync(join(root, ".agentflows")), false);
});
