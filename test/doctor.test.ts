import "./git-isolation.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkAgents, checkCwdProject, checkFolderPermissions, checkProject, checkFolders, checkNode, checkTrackerEnv, checkWebBuild, configuredAgentIds, doctor, failed, octalMode, report, servePreflight, summary, tildify, useColor, type Finding } from "../src/doctor.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { sourceFiles, writeStamp } from "../src/web-build.ts";

const repo = new URL("..", import.meta.url).pathname;
const temp = (prefix: string) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

/** A PATH folder holding an executable for each name. */
const binDir = (...names: string[]) => {
  const dir = temp("doctor-bin-");
  for (const name of names) {
    writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
};

/** A report row as printed: its status, check and message, the column the message starts at, and its fix and that column. */
type Row = { status: string; check: string; message: string; messageCol: number; fix?: string; fixCol?: number };

/** The rows of a report (colour codes dropped), read back from the column layout: a check with its own line has its message on the next. */
const rows = (out: string): Row[] => {
  const lines = out.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const found: Row[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(ok {2}|WARN|FAIL) {2}(.*)$/.exec(lines[i]);
    if (!m) continue;
    const gap = / {2,}/.exec(m[2]);
    let row: Row;
    if (gap) row = { status: m[1].trim(), check: m[2].slice(0, gap.index), message: m[2].slice(gap.index + gap[0].length), messageCol: 6 + gap.index + gap[0].length };
    else {
      i++;
      row = { status: m[1].trim(), check: m[2], message: lines[i].trimStart(), messageCol: lines[i].length - lines[i].trimStart().length };
    }
    const fix = /^( +)fix: (.*)$/.exec(lines[i + 1] ?? "");
    if (fix) {
      row.fix = fix[2];
      row.fixCol = fix[1].length;
      i++;
    }
    found.push(row);
  }
  return found;
};

/** The one row with this status and check; fails the test, showing the output, when there is none. */
const row = (out: string, status: string, check: string) => {
  const r = rows(out).find((x) => x.status === status && x.check === check);
  assert.ok(r, `no ${status} ${check} row in:\n${out}`);
  return r;
};

/** Every message starts in one column, and every fix starts in that column too. */
const assertAligned = (out: string) => {
  const cols = new Set(rows(out).flatMap((r) => [r.messageCol, ...(r.fixCol === undefined ? [] : [r.fixCol])]));
  assert.equal(cols.size, 1, `messages and fixes start in columns ${[...cols].join(", ")}:\n${out}`);
};

test("node: passes on Node 24 or 26 running and first on PATH", () => {
  const f = checkNode({ PATH: binDir("node") }, "26.3.0", () => "26.3.0");
  assert.equal(f.status, "ok");
  assert.match(f.message, /node on PATH is 26\.3\.0 \(.*\/node\)/);
  const lts = checkNode({ PATH: binDir("node") }, "24.13.0", () => "24.13.0");
  assert.equal(lts.status, "ok");
  assert.match(lts.message, /node on PATH is 24\.13\.0/);
});

test("node: fails on Node below 24 on PATH, naming nvm use 24", () => {
  const f = checkNode({ PATH: binDir("node") }, "26.3.0", () => "22.13.1");
  assert.equal(f.status, "fail");
  assert.match(f.message, /node on PATH is 22\.13\.1 .*below 24/);
  assert.match(f.fix!, /nvm use 24/);
});

test("node: fails when agentflows itself runs on Node below 24, or no node is on PATH", () => {
  const old = checkNode({ PATH: binDir("node") }, "22.13.1", () => "26.3.0");
  assert.equal(old.status, "fail");
  assert.match(old.message, /runs on Node 22\.13\.1/);
  assert.match(old.fix!, /Node 24 first on PATH/);
  const none = checkNode({ PATH: binDir() }, "26.3.0", () => "26.3.0");
  assert.equal(none.status, "fail");
  assert.match(none.message, /no node on PATH/);
});

test("agents: an agent agents.json names passes when its command is on PATH", () => {
  const [f] = checkAgents(DEFAULT_AGENTS, ["claude"], { PATH: binDir("claude-agent-acp") });
  assert.equal(f.status, "ok");
  assert.match(f.message, /claude-agent-acp at .*\/claude-agent-acp/);
});

test("agents: an agent agents.json names fails when its command is missing, naming the install", () => {
  const findings = checkAgents(DEFAULT_AGENTS, ["claude", "copilot", "codex"], { PATH: binDir() });
  assert.deepEqual(findings.map((f) => [f.check, f.status]), [["agent claude", "fail"], ["agent copilot", "fail"], ["agent codex", "fail"]]);
  assert.match(findings[0].fix!, /npm install -g @agentclientprotocol\/claude-agent-acp@/);
  assert.match(findings[1].fix!, /npm install -g @github\/copilot/);
  assert.match(findings[2].fix!, /npm install -g @agentclientprotocol\/codex-acp@/);
});

test("agents: with no agents.json, a missing default only warns; none at all fails", () => {
  const some = checkAgents(DEFAULT_AGENTS, null, { PATH: binDir("claude-agent-acp") });
  assert.deepEqual(some.map((f) => [f.check, f.status]), [["agent claude", "ok"], ["agent copilot", "warn"], ["agent codex", "warn"]]);
  assert.equal(failed(some), false);
  const none = checkAgents(DEFAULT_AGENTS, null, { PATH: binDir() });
  assert.equal(failed(none), true);
  assert.match(none.at(-1)!.fix!, /install one of the agents above/);
});

test("agents: agents.json's ids are what it names, not the defaults it is laid over", () => {
  const dir = temp("doctor-data-");
  assert.equal(configuredAgentIds(join(dir, "agents.json")), null);
  writeFileSync(join(dir, "agents.json"), JSON.stringify({ copilot: { command: ["/opt/copilot", "--acp"] } }));
  assert.deepEqual(configuredAgentIds(join(dir, "agents.json")), ["copilot"]);
});

/** A source checkout whose web/dist is stamped from its web/src. */
const checkout = () => {
  const root = temp("doctor-web-");
  mkdirSync(join(root, "web", "src"), { recursive: true });
  writeFileSync(join(root, "package-lock.json"), "{}");
  writeFileSync(join(root, "web", "vite.config.ts"), "export default {}");
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const a = 1;");
  const dist = join(root, "web", "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<html></html>");
  writeStamp(root, dist, sourceFiles(root, [join(root, "web", "src", "App.tsx")]));
  return root;
};

test("web build: passes when web/dist matches web/src", () => {
  assert.equal(checkWebBuild(checkout(), {}).status, "ok");
});

test("web build: a web/dist older than web/src warns while serve rebuilds it, and fails with the rebuild off, naming npm run build:web", () => {
  const root = checkout();
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const a = 2;");
  const rebuilt = checkWebBuild(root, {});
  assert.equal(rebuilt.status, "warn");
  assert.match(rebuilt.message, /web\/dist was built from other source; serve rebuilds it/);
  const off = checkWebBuild(root, { AGENTFLOWS_NO_WEB_BUILD: "1" });
  assert.equal(off.status, "fail");
  assert.equal(off.fix, "npm run build:web");
});

test("folders: passes for a fixture with no AGENTS.md or CLAUDE.md above it, even with its own", () => {
  const fixture = join(temp("doctor-clean-"), "fixture");
  mkdirSync(fixture);
  writeFileSync(join(fixture, "AGENTS.md"), "the fixture's own");
  const [f] = checkFolders([{ path: fixture, kind: "fixture" }]);
  assert.equal(f.status, "ok");
});

test("folders: fails for a fixture or worktrees folder under an AGENTS.md or CLAUDE.md, naming the file and where to move it", () => {
  const parent = temp("doctor-parent-");
  writeFileSync(join(parent, "CLAUDE.md"), "parent rules");
  const [fixture, worktrees] = checkFolders([
    { path: join(parent, "a", "fixture"), kind: "fixture" },
    { path: join(parent, "worktrees"), kind: "worktrees" },
  ]);
  assert.equal(fixture.status, "fail");
  assert.match(fixture.message, new RegExp(`would load ${join(parent, "CLAUDE.md")}`));
  assert.match(fixture.fix!, /make the fixture in a folder with no AGENTS\.md or CLAUDE\.md above it/);
  assert.equal(worktrees.status, "fail");
  assert.match(worktrees.fix!, /set AGENTFLOWS_WORKTREES/);
});

const gh = (from: "flag" | "cwd" | "picked" = "cwd") => ({ root: "/repos/web", tickets: "github", url: "https://github.com/o/web", from });

test("tracker env: passes with a GitHub tracker and no Azure token, naming the project; not checked for other trackers", () => {
  const f = checkTrackerEnv({ active: gh() }, {})!;
  assert.equal(f.status, "ok");
  assert.match(f.message, /\/repos\/web tracks tickets in GitHub/);
  assert.equal(checkTrackerEnv({ active: { root: "/repos/boards", tickets: "azure", from: "cwd" } }, { AZURE_DEVOPS_EXT_PAT: "x" }), null);
  assert.equal(checkTrackerEnv({ active: null }, { AZURE_DEVOPS_EXT_PAT: "x" }), null);
});

test("tracker env: fails with AZURE_DEVOPS_EXT_PAT set and a GitHub tracker when nothing here uses Azure, naming the project and the unset", () => {
  const f = checkTrackerEnv({ active: gh(), others: [{ root: "/repos/other", tickets: "github" }] }, { AZURE_DEVOPS_EXT_PAT: "secret-token-123" })!;
  assert.equal(f.status, "fail");
  assert.match(f.message, /but \/repos\/web tracks tickets in GitHub/);
  assert.match(f.fix!, /unset AZURE_DEVOPS_EXT_PAT/);
  assert.doesNotMatch(report([f]), /secret-token-123/);
});

test("tracker env: only warns when another project serve serves tracks tickets in Azure Boards", () => {
  const f = checkTrackerEnv({ active: gh("picked"), others: [{ root: "/repos/boards", tickets: "azure" }] }, { AZURE_DEVOPS_EXT_PAT: "x" })!;
  assert.equal(f.status, "warn");
  assert.match(f.message, /serve also serves \/repos\/boards, which tracks tickets in Azure Boards/);
  assert.match(f.fix!, /runs on \/repos\/web get the token too/);
});

test("project: a cwd repo that is no agentflows project warns, names the picked project judged instead, and suggests init", () => {
  const scope = { active: gh("picked"), uninitialized: "/repos/boards" };
  const f = checkCwdProject(scope)!;
  assert.equal(f.status, "warn");
  assert.match(f.message, /\/repos\/boards is a git repo but not an agentflows project .*judged \/repos\/web, the project you picked last/);
  assert.match(f.fix!, /run `agentflows init` in \/repos\/boards/);
  assert.match(checkCwdProject({ active: null, uninitialized: "/repos/boards" })!.message, /no project to judge/);
  assert.equal(checkCwdProject({ active: gh("flag"), uninitialized: "/repos/boards" }), null);
  assert.equal(checkCwdProject({ active: gh("picked") }), null);
  // When the cwd's repo is the project serve opens, checkProject fails on the missing file instead.
  assert.equal(checkCwdProject({ active: { root: "/repos/boards", from: "picked", file: "missing" }, uninitialized: "/repos/boards" }), null);
  assert.equal(checkCwdProject({ active: { root: "/repos/boards", from: "cwd", file: "missing" }, uninitialized: "/repos/boards" }), null);
  // The cwd repo's tracker is unknown until init, so the Azure token only warns.
  const t = checkTrackerEnv(scope, { AZURE_DEVOPS_EXT_PAT: "x" })!;
  assert.equal(t.status, "warn");
  assert.match(t.message, /\/repos\/boards may need it once `agentflows init` runs there/);
});

test("project: the project serve opens fails with no project.json, a broken one, or no tracker, each naming the init that fixes it (#511)", () => {
  const missing = checkProject({ active: { root: "/repos/boards", from: "cwd", file: "missing" } }, {});
  assert.deepEqual(missing.map((f) => [f.check, f.status]), [["project", "fail"]]);
  assert.equal(missing[0].message, "/repos/boards, the project here, has no .agentflows/project.json, so serve doesn't know its ticket tracker");
  assert.equal(missing[0].fix, "run `agentflows init` in /repos/boards, then start again");
  assert.match(checkProject({ active: { root: "/repos/boards", from: "picked", file: "missing" } }, {})[0].message, /the project you picked last, has no/);
  const invalid = checkProject({ active: { root: "/repos/boards", from: "flag", file: "invalid" } }, {})[0];
  assert.equal(invalid.status, "fail");
  assert.match(invalid.message, /the project --project names, has a \.agentflows\/project\.json that is not valid JSON/);
  assert.match(invalid.fix!, /^fix the JSON in \/repos\/boards\/\.agentflows\/project\.json, or move it aside and run `agentflows init` in \/repos\/boards$/);
  const unreadable = checkProject({ active: { root: "/repos/boards", from: "cwd", file: "unreadable", error: "EACCES" } }, {})[0];
  assert.deepEqual([unreadable.status, unreadable.message, unreadable.fix], ["fail", "/repos/boards, the project here, has a .agentflows/project.json that can't be read (EACCES)", "make /repos/boards/.agentflows/project.json a file you can read, then start again"]);
  const none = checkProject({ active: { root: "/repos/boards", from: "cwd" } }, {})[0];
  assert.equal(none.status, "fail");
  assert.match(none.message, /names no ticket tracker/);
  assert.match(none.fix!, /to pick one \(github, azure or none\)/);
  assert.deepEqual(checkProject({ active: null }, {}), []);
});

test("project: Azure Boards needs the token and the project link; az missing only warns; the token's value is never shown (#511)", () => {
  const boards = (url = "https://dev.azure.com/org/proj") => ({ active: { root: "/repos/boards", tickets: "azure", url, from: "cwd" as const } });
  const noToken = checkProject(boards(), {}, { has: () => true });
  assert.deepEqual(noToken.map((f) => [f.check, f.status]), [["tracker", "fail"]]);
  assert.equal(noToken[0].message, "/repos/boards tracks tickets in Azure Boards, but AZURE_DEVOPS_EXT_PAT is not set");
  assert.match(noToken[0].fix!, /^export AZURE_DEVOPS_EXT_PAT=<.*> in the shell that starts serve$/);
  const noLink = checkProject(boards(""), { AZURE_DEVOPS_EXT_PAT: "secret-pat-9" }, { has: () => true });
  assert.deepEqual(noLink.map((f) => [f.message, f.fix]), [["/repos/boards tracks tickets in Azure Boards, but no Azure DevOps project link for tickets", "run agentflows init --tickets azure=<url> in /repos/boards"]]);
  const ready = checkProject(boards(), { AZURE_DEVOPS_EXT_PAT: "secret-pat-9" }, { has: () => true });
  assert.deepEqual(ready.map((f) => [f.check, f.status]), [["tracker", "ok"]]);
  const noAz = checkProject(boards(), { AZURE_DEVOPS_EXT_PAT: "secret-pat-9" }, { has: () => false });
  assert.deepEqual(noAz.map((f) => [f.check, f.status]), [["tracker", "ok"], ["tracker az", "warn"]]);
  assert.doesNotMatch(report([...noLink, ...ready, ...noAz]), /secret-pat-9/);
});

test("project: GitHub Issues needs gh signed in to the tickets host, read offline; the none tracker needs nothing (#511)", () => {
  const asked: string[] = [];
  const signedOut = checkProject({ active: { root: "/repos/web", tickets: "github", url: "https://ghe.example.com/o/web", from: "cwd" } }, {}, { ghSignedIn: (h) => (asked.push(h), false) });
  assert.deepEqual(asked, ["ghe.example.com"]);
  assert.deepEqual(signedOut.map((f) => [f.status, f.message, f.fix]), [["fail", "/repos/web tracks tickets in GitHub Issues, but gh is not signed in to ghe.example.com", "gh auth login --hostname ghe.example.com"]]);
  const noGh = checkProject({ active: gh() }, {}, { ghSignedIn: () => "no gh" })[0];
  assert.equal(noGh.message, "/repos/web tracks tickets in GitHub Issues, but gh is not installed");
  assert.match(noGh.fix!, /install the GitHub CLI .*gh auth login --hostname github\.com/);
  assert.deepEqual(checkProject({ active: gh() }, {}, { ghSignedIn: () => true }).map((f) => [f.check, f.status]), [["tracker", "ok"]]);
  const unsure = checkProject({ active: gh() }, {}, { ghSignedIn: () => "unknown" });
  assert.deepEqual(unsure.map((f) => [f.check, f.status]), [["tracker", "warn"]], "a gh that fails for another reason only warns");
  assert.match(unsure[0].message, /gh auth token --hostname github\.com failed/);
  const withUser = checkProject({ active: { ...gh(), url: "https://someone@github.com:443/o/web" } }, {}, { ghSignedIn: (h) => (asked.push(h), true) });
  assert.equal(withUser[0].status, "ok");
  assert.equal(asked.at(-1), "github.com", "user info and port are not part of the host gh is asked about");
  const noLink = checkProject({ active: { ...gh(), url: "" } }, {}, { ghSignedIn: () => assert.fail("gh is not asked about a host the link doesn't name") });
  assert.deepEqual(noLink.map((f) => [f.status, f.message, f.fix]), [["fail", "/repos/web tracks tickets in GitHub Issues, but no GitHub repo link for tickets", "run agentflows init --tickets github=<url> in /repos/web"]]);
  const sshLink = checkProject({ active: { ...gh(), url: "git@ghe.corp:o/web.git" } }, {}, { ghSignedIn: () => assert.fail("no host to ask gh about") });
  assert.deepEqual(sshLink.map((f) => [f.status, f.message]), [["fail", "/repos/web tracks tickets in GitHub Issues, but the GitHub repo link for tickets (git@ghe.corp:o/web.git) names no host"]]);
  const httpLink = checkProject({ active: { ...gh(), url: "http://ghe.corp/o/web" } }, {}, { ghSignedIn: (h) => (asked.push(h), true) });
  assert.equal(httpLink[0].status, "ok");
  assert.equal(asked.at(-1), "ghe.corp", "an http link is judged against its own host");
  assert.match(sshLink[0].fix!, /^run agentflows init --tickets github=https:\/\/<host>\/<owner>\/<repo> in \/repos\/web$/);
  const old = checkProject({ active: gh() }, {}, { ghSignedIn: () => "old gh" })[0];
  assert.deepEqual([old.status, old.message], ["fail", "/repos/web tracks tickets in GitHub Issues, but gh is too old to have gh auth token"]);
  assert.match(old.fix!, /^upgrade the GitHub CLI/);
  const none = checkProject({ active: { root: "/repos/docs", tickets: "none", url: "", from: "cwd" } }, {}, { ghSignedIn: () => assert.fail("not asked") });
  assert.deepEqual(none.map((f) => [f.check, f.status]), [["tracker", "ok"]]);
});

test("doctor runs every check, and the report prints each failure's fix", () => {
  const findings = doctor({
    env: { PATH: binDir("node") },
    node: "26.3.0",
    nodeVersionOf: () => "22.13.1",
    packageDir: checkout(),
    agents: DEFAULT_AGENTS,
    configuredAgents: ["claude"],
    folders: [{ path: join(temp("doctor-w-"), "worktrees"), kind: "worktrees" }],
    projects: { active: gh("picked"), uninitialized: "/repos/boards" },
    setup: { ghSignedIn: () => true },
  });
  assert.deepEqual(findings.map((f) => [f.check, f.status]).slice(4), [["project", "warn"], ["tracker", "ok"], ["tracker env", "ok"]]);
  assert.deepEqual(findings.map((f) => [f.check.split(" ")[0], f.status]).slice(0, 4), [["node", "fail"], ["agent", "fail"], ["web", "ok"], ["worktrees", "ok"]]);
  const node = row(report(findings), "FAIL", "node");
  assert.match(node.message, /^node on PATH is 22\.13\.1 /);
  assert.match(node.fix!, /^put Node 24 first on PATH/);
  assertAligned(report(findings));
});

/** `agentflows serve` with the given args and env; resolves once it exits or prints that it listens (then it is killed). */
const serve = (args: string[], env: Record<string, string>, cwd = temp("doctor-cwd-")) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [join(repo, "src", "cli.ts"), "serve", "--port", "0", ...args], {
      env: { ...process.env, AGENTFLOWS_HOME: temp("doctor-home-"), T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_NO_WEB_BUILD: "1", ...env },
      cwd,
    });
    let out = "";
    const timer = setTimeout(() => child.kill(), 20_000);
    const collect = (b: Buffer) => {
      out += b;
      if (/agentflows on http/.test(out)) child.kill();
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });

test("serve runs the doctor first and stops on a failure, unless --skip-doctor", async () => {
  const parent = temp("doctor-serve-");
  writeFileSync(join(parent, "AGENTS.md"), "parent rules");
  const env = { AGENTFLOWS_WORKTREES: join(parent, "worktrees") };
  const stopped = await serve([], env);
  assert.equal(stopped.code, 1);
  const worktrees = row(stopped.out, "FAIL", `worktrees ${join(parent, "worktrees")}`);
  assert.match(worktrees.message, /would load .*AGENTS\.md/);
  assert.match(worktrees.fix!, /^set AGENTFLOWS_WORKTREES/);
  assertAligned(stopped.out);
  // The count line comes last, after the sentence that points at the FAIL lines.
  assert.match(stopped.out, /serve did not start; fix the FAIL lines above, or start it with --skip-doctor.*\n\d+ ok( · \d+ warnings?)? · \d+ failures?\n/);
  assert.doesNotMatch(stopped.out, /agentflows on http/);
  const skipped = await serve(["--skip-doctor"], env);
  assert.match(skipped.out, /agentflows on http/);
  assert.doesNotMatch(skipped.out, /FAIL/);
});

test("serve stops on a project whose Azure Boards setup lacks the token, naming the export; with the token set the tracker row passes (#511)", async () => {
  const boards = repoWith("doctor-boards-", JSON.stringify({ tickets: { kind: "azure", url: "https://dev.azure.com/org/proj" }, code: { url: "" } }));
  const env = { AGENTFLOWS_WORKTREES: join(temp("doctor-wt-"), "worktrees"), AZURE_DEVOPS_EXT_PAT: "" };
  const stopped = await serve([], env, boards);
  assert.equal(stopped.code, 1, stopped.out);
  assert.equal(row(stopped.out, "FAIL", "tracker").message, `${boards} tracks tickets in Azure Boards, but AZURE_DEVOPS_EXT_PAT is not set`);
  assert.doesNotMatch(stopped.out, /agentflows on http/);
  const started = await serve([], { ...env, AZURE_DEVOPS_EXT_PAT: "secret-pat-9" }, boards);
  assert.doesNotMatch(started.out, /^FAIL {2}tracker/m);
  assert.doesNotMatch(started.out, /secret-pat-9/);
});

test("servePreflight: a failure stops serve and prints every row, the sentence, then the count line; warnings alone print without ok rows or a count", () => {
  const stop = servePreflight(sample, { home: "/home/ana" });
  assert.equal(stop.start, false);
  assert.match(stop.text!, /^ok {4}node/m);
  assert.match(stop.text!, /\n\nagentflows: serve did not start; fix the FAIL lines above, or start it with --skip-doctor.*\n1 ok · 1 warning · 1 failure$/);
  assertAligned(stop.text!.split("\n\n")[0]);
  const warn = servePreflight(sample.slice(0, 2), { home: "/home/ana" });
  assert.equal(warn.start, true);
  assert.equal(warn.text, ["WARN  data folder ~/.agentflows  mode 0755 lets group or other users in", "                                 fix: chmod 700 ~/.agentflows"].join("\n"));
  assert.deepEqual(servePreflight(sample.slice(0, 1), {}), { start: true });
  assert.match(servePreflight(sample, { color: true }).text!, /\x1b\[31;1mFAIL/);
});

test("serve's startup lines name the data folder whose runs the Usage page counts (#430)", async () => {
  const home = temp("doctor-home-");
  const { out } = await serve(["--skip-doctor"], { AGENTFLOWS_HOME: home, AGENTFLOWS_WORKTREES: join(temp("doctor-wt-"), "worktrees") });
  assert.match(out, /agentflows on http:\/\/127\.0\.0\.1:\d+\/#token=\S+\nData folder: (.+) \(runs, usage and settings; the Usage page counts only this one\)\n/);
  assert.equal(/Data folder: (.+) \(/.exec(out)![1], home);
});

test("doctor --agents checks only the agents it names, and fails on a missing one", () => {
  const bin = binDir();
  symlinkSync(process.execPath, join(bin, "node"));
  const run = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], {
    env: { PATH: bin, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: temp("doctor-home-"), T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: join(temp("doctor-w-"), "worktrees") },
    cwd: temp("doctor-cwd-"),
    encoding: "utf8",
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(row(run.stdout, "FAIL", "agent claude").message, "claude-agent-acp is not on PATH");
  assert.doesNotMatch(run.stdout, /agent copilot|agent codex|none of the default agents/);
});

test("doctor from a git repo that is no agentflows project says so, and the Azure token on the picked GitHub project only warns", () => {
  const bin = binDir();
  symlinkSync(process.execPath, join(bin, "node"));
  const picked = temp("doctor-picked-");
  spawnSync("git", ["init", "-q", picked]);
  mkdirSync(join(picked, ".agentflows"));
  writeFileSync(join(picked, ".agentflows", "project.json"), JSON.stringify({ tickets: { kind: "github", url: "" }, code: { url: "" } }));
  const cwd = temp("doctor-boards-");
  spawnSync("git", ["init", "-q", cwd]);
  const home = temp("doctor-home-");
  writeFileSync(join(home, "config.json"), JSON.stringify({ project: picked }));
  const run = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: home, T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: join(temp("doctor-w-"), "worktrees"), AZURE_DEVOPS_EXT_PAT: "x" },
    cwd,
    encoding: "utf8",
  });
  const project = row(run.stdout, "WARN", "project");
  assert.match(project.message, new RegExp(`^${cwd} is a git repo but not an agentflows project .*judged ${picked}, the project you picked last$`));
  assert.equal(project.fix, `run \`agentflows init\` in ${cwd} to make it a project, then start again`);
  assert.match(row(run.stdout, "WARN", "tracker env").message, new RegExp(`^AZURE_DEVOPS_EXT_PAT is set, but ${picked} tracks tickets in GitHub; ${cwd} may need it`));
  assertAligned(run.stdout);
  assert.doesNotMatch(run.stdout, /^FAIL {2}tracker env/m);
});

/** A git repo whose `.agentflows/project.json` holds `json` (as written); none when `json` is undefined. */
const repoWith = (prefix: string, json?: string) => {
  const dir = temp(prefix);
  spawnSync("git", ["init", "-q", dir]);
  if (json !== undefined) {
    mkdirSync(join(dir, ".agentflows"));
    writeFileSync(join(dir, ".agentflows", "project.json"), json);
  }
  return dir;
};
const tracker = (kind: string) => JSON.stringify({ tickets: { kind, url: "" }, code: { url: "" } });

/** `agentflows doctor --agents claude` from `cwd`, with `config` as config.json and AZURE_DEVOPS_EXT_PAT set. */
const doctorFrom = (cwd: string, config: object, args: string[] = []) => {
  const bin = binDir();
  symlinkSync(process.execPath, join(bin, "node"));
  // A gh that is signed in, so the tracker row doesn't depend on this machine's gh.
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const home = temp("doctor-home-");
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  return spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude", ...args], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: home, T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: join(temp("doctor-w-"), "worktrees"), AZURE_DEVOPS_EXT_PAT: "x" },
    cwd,
    encoding: "utf8",
  }).stdout;
};

test("doctor with --project judges that project even from a repo that is no project: no project warning, and the token still fails", () => {
  const web = repoWith("doctor-web-", tracker("github"));
  const out = doctorFrom(repoWith("doctor-boards-"), {}, ["--project", web]);
  assert.doesNotMatch(out, /^WARN {2}project/m);
  assert.equal(row(out, "FAIL", "tracker env").message, `AZURE_DEVOPS_EXT_PAT is set, but ${web} tracks tickets in GitHub`);
});

test("doctor outside git judges the picked project without a project warning, and the token fails naming it", () => {
  const web = repoWith("doctor-web-", tracker("github"));
  const out = doctorFrom(temp("doctor-nogit-"), { project: web });
  assert.doesNotMatch(out, /^WARN {2}project/m);
  assert.equal(row(out, "FAIL", "tracker env").message, `AZURE_DEVOPS_EXT_PAT is set, but ${web} tracks tickets in GitHub`);
});

test("doctor: a known project on Azure Boards makes the token only warn, and a malformed project.json on another known project is skipped", () => {
  const web = repoWith("doctor-web-", tracker("github"));
  const boards = repoWith("doctor-boards-", tracker("azure"));
  const broken = repoWith("doctor-broken-", "{ not json");
  const out = doctorFrom(temp("doctor-nogit-"), { project: web, knownProjects: [web, broken, boards] });
  assert.equal(row(out, "WARN", "tracker env").message, `AZURE_DEVOPS_EXT_PAT is set, but ${web} tracks tickets in GitHub; serve also serves ${boards}, which tracks tickets in Azure Boards`);
  // Only the broken one: the token still fails, rather than doctor stopping on the bad JSON.
  assert.match(doctorFrom(temp("doctor-nogit-"), { project: web, knownProjects: [web, broken] }), /^FAIL {2}tracker env/m);
});

test("doctor with a malformed config.json reports it as a failure and still prints the other checks, with or without --project", () => {
  const web = repoWith("doctor-web-", tracker("github"));
  for (const args of [["--project", web], []]) {
    const bin = binDir();
    symlinkSync(process.execPath, join(bin, "node"));
    const home = temp("doctor-home-");
    writeFileSync(join(home, "config.json"), "{ broken");
    const run = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude", ...args], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: home, T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: join(temp("doctor-w-"), "worktrees"), AZURE_DEVOPS_EXT_PAT: "x" },
      cwd: web,
      encoding: "utf8",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    const config = row(run.stdout, "FAIL", "config");
    assert.match(config.message, new RegExp(`^${join(home, "config.json")} is not valid JSON`));
    assert.match(config.fix!, new RegExp(`^fix the JSON in ${join(home, "config.json")}`));
    row(run.stdout, "ok", "node");
    assert.equal(row(run.stdout, "FAIL", "tracker env").message, `AZURE_DEVOPS_EXT_PAT is set, but ${web} tracks tickets in GitHub`);
    assertAligned(run.stdout);
    assert.equal(run.stderr, "", "no stack trace");
  }
});

test("doctor from a repo with an .agentflows/ folder but no project.json fails, says so and suggests init (#511)", () => {
  const cwd = repoWith("doctor-flowsonly-");
  mkdirSync(join(cwd, ".agentflows", "flows"), { recursive: true });
  const out = doctorFrom(cwd, {});
  const project = row(out, "FAIL", "project");
  assert.match(project.message, new RegExp(`^${cwd}, the project here, has no \\.agentflows/project\\.json`));
  assert.match(project.fix!, new RegExp(`^run \`agentflows init\` in ${cwd}`));
  assert.doesNotMatch(out, /tracker env/);
});

test("doctor tells a project.json it can't read apart from one that isn't valid JSON (#511)", () => {
  const locked = repoWith("doctor-locked-", tracker("github"));
  chmodSync(join(locked, ".agentflows", "project.json"), 0o000);
  try {
    assert.equal(row(doctorFrom(locked, {}), "FAIL", "project").message, `${locked}, the project here, has a .agentflows/project.json that can't be read (EACCES)`);
  } finally {
    chmodSync(join(locked, ".agentflows", "project.json"), 0o644);
  }
  const broken = repoWith("doctor-badjson-", "{ nope");
  const bad = row(doctorFrom(broken, {}), "FAIL", "project");
  assert.equal(bad.message, `${broken}, the project here, has a .agentflows/project.json that is not valid JSON`);
  assert.match(bad.fix!, /^fix the JSON in /);
});

test("folder modes: a loose folder warns with its chmod 700, a 0700 one passes, a missing one is skipped", () => {
  const root = temp("doctor-modes-");
  const loose = join(root, "data");
  const tight = join(root, "runs");
  mkdirSync(loose);
  chmodSync(loose, 0o755);
  mkdirSync(tight);
  chmodSync(tight, 0o700);
  const findings = checkFolderPermissions([
    { name: "data folder", path: loose },
    { name: "runs root", path: tight },
    { name: "worktrees root", path: join(root, "worktrees") },
  ]);
  assert.deepEqual(findings.map((f) => [f.check, f.status]), [[`data folder ${loose}`, "warn"], [`runs root ${tight}`, "ok"]]);
  assert.match(findings[0].message, /mode 0755 lets group or other users in/);
  assert.equal(findings[0].fix, `chmod 700 ${loose}`);
  assert.equal(findings[1].fix, undefined);
});

test("folder modes: group-only access warns too, and a path with a space is quoted in the chmod", () => {
  const dir = join(temp("doctor-modes-"), "my data");
  mkdirSync(dir);
  chmodSync(dir, 0o710);
  const [f] = checkFolderPermissions([{ name: "data folder", path: dir }]);
  assert.equal(f.status, "warn");
  assert.equal(f.fix, `chmod 700 '${dir}'`);
});

test("folder modes: a folder whose mode can't be read warns with the error code instead of being skipped", () => {
  const root = temp("doctor-modes-");
  const loop = join(root, "loop");
  symlinkSync(join(root, "back"), loop);
  symlinkSync(loop, join(root, "back"));
  const [f] = checkFolderPermissions([{ name: "data folder", path: loop }]);
  assert.equal(f.check, `data folder ${loop}`);
  assert.equal(f.status, "warn");
  assert.match(f.message, /could not read its mode \(ELOOP\)/);
});

test("octalMode prints the four-digit permission bits", () => {
  assert.equal(octalMode(0o40755), "0755");
  assert.equal(octalMode(0o600), "0600");
});

test("folder modes: a loose folder is a warning, so doctor does not fail on it", () => {
  const dir = temp("doctor-modes-");
  chmodSync(dir, 0o777);
  const findings = doctor({
    env: { PATH: binDir("node", "claude-agent-acp") },
    node: "26.3.0",
    nodeVersionOf: () => "26.3.0",
    packageDir: checkout(),
    agents: DEFAULT_AGENTS,
    configuredAgents: ["claude"],
    folders: [],
    ownerOnlyFolders: [{ name: "worktrees root", path: dir }],
  });
  assert.equal(findings.at(-1)!.status, "warn");
  assert.equal(failed(findings), false);
  const loose = row(report(findings), "WARN", `worktrees root ${dir}`);
  assert.match(loose.message, /^mode 0777 /);
  assert.equal(loose.fix, `chmod 700 ${dir}`);
  assertAligned(report(findings));
});

test("doctor prints the chmod for a loose data folder and worktrees root", () => {
  const bin = binDir("claude-agent-acp");
  symlinkSync(process.execPath, join(bin, "node"));
  const data = temp("doctor-home-");
  chmodSync(data, 0o755);
  const worktrees = temp("doctor-w-");
  chmodSync(worktrees, 0o775);
  const env = { PATH: bin, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: data, T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: worktrees };
  const run = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], { env, cwd: temp("doctor-cwd-"), encoding: "utf8" });
  const dataRow = row(run.stdout, "WARN", `data folder ${data}`);
  assert.match(dataRow.message, /^mode 0755 /);
  assert.equal(dataRow.fix, `chmod 700 ${data}`);
  const worktreesRow = row(run.stdout, "WARN", `worktrees root ${worktrees}`);
  assert.match(worktreesRow.message, /^mode 0775 /);
  assert.equal(worktreesRow.fix, `chmod 700 ${worktrees}`);
  assert.equal(row(run.stdout, "ok", `runs root ${data}/runs`).message, "only you can open it");
  assertAligned(run.stdout);
});

const sample: Finding[] = [
  { check: "node", status: "ok", message: "Node 26.3.0" },
  { check: "data folder /home/ana/.agentflows", status: "warn", message: "mode 0755 lets group or other users in", fix: "chmod 700 /home/ana/.agentflows" },
  { check: "tracker env", status: "fail", message: "AZURE_DEVOPS_EXT_PAT is set, but /home/ana/web tracks tickets in GitHub", fix: "unset AZURE_DEVOPS_EXT_PAT" },
];

test("report: aligns the message column, puts each fix under its message, shortens home to ~, and ends with the count line", () => {
  const out = report(sample, { home: "/home/ana", summary: true });
  assert.equal(
    out,
    [
      "ok    node                       Node 26.3.0",
      "WARN  data folder ~/.agentflows  mode 0755 lets group or other users in",
      "                                 fix: chmod 700 ~/.agentflows",
      "FAIL  tracker env                AZURE_DEVOPS_EXT_PAT is set, but ~/web tracks tickets in GitHub",
      "                                 fix: unset AZURE_DEVOPS_EXT_PAT",
      "",
      "1 ok · 1 warning · 1 failure",
    ].join("\n"),
  );
  assert.doesNotMatch(out, /\x1b\[/);
});

test("report: a check name past the cap takes its own line, with its message and fix under the column", () => {
  const long = "worktrees root /a/very/long/folder/somewhere/far/away/worktrees";
  const out = report([
    { check: "node", status: "ok", message: "fine" },
    { check: long, status: "warn", message: "mode 0775 lets group or other users in", fix: "chmod 700 x" },
  ]);
  assert.equal(out, ["ok    node  fine", `WARN  ${long}`, "            mode 0775 lets group or other users in", "            fix: chmod 700 x"].join("\n"));
  assertAligned(out);
});

test("report: colours ok green, WARN yellow and FAIL red only when asked", () => {
  const out = report(sample, { color: true, summary: true });
  assert.match(out, /^\x1b\[32mok {2}\x1b\[0m {2}node/m);
  assert.match(out, /^\x1b\[33;1mWARN\x1b\[0m {2}data folder/m);
  assert.match(out, /^\x1b\[31;1mFAIL\x1b\[0m {2}tracker env/m);
  assert.match(out, /\x1b\[31;1m1 failure\x1b\[0m$/);
});

test("summary: leaves out warnings and failures when there are none, and plurals the rest", () => {
  assert.equal(summary([sample[0], sample[0]]), "2 ok");
  assert.equal(summary([sample[1], sample[1], sample[2], sample[2]]), "0 ok · 2 warnings · 2 failures");
});

test("tildify: shortens home only where it starts a path, and leaves quoted paths whole so a fix still pastes", () => {
  assert.equal(tildify("chmod 700 /home/ana/a", "/home/ana"), "chmod 700 ~/a");
  assert.equal(tildify("/home/ana", "/home/ana"), "~");
  assert.equal(tildify("(at /home/ana/bin/node)", "/home/ana"), "(at ~/bin/node)");
  assert.equal(tildify("chmod 700 '/home/ana/a b'", "/home/ana"), "chmod 700 '/home/ana/a b'");
  assert.equal(tildify("/home/anabel/x", "/home/ana"), "/home/anabel/x");
  // bash doesn't expand ~ after = in an argument, so `--root=~/x` would not paste.
  assert.equal(tildify("agentflows wait r --root=/home/ana/x", "/home/ana"), "agentflows wait r --root=/home/ana/x");
  assert.equal(tildify("/home/ana/x", undefined), "/home/ana/x");
});

test("useColor: NO_COLOR wins, FORCE_COLOR forces it unless 0 or false, else only on a TTY", () => {
  assert.equal(useColor({ isTTY: true }, {}), true);
  assert.equal(useColor({ isTTY: false }, {}), false);
  assert.equal(useColor({}, {}), false);
  assert.equal(useColor({ isTTY: true }, { NO_COLOR: "1" }), false);
  assert.equal(useColor({ isTTY: true }, { NO_COLOR: "1", FORCE_COLOR: "1" }), false);
  assert.equal(useColor({ isTTY: false }, { FORCE_COLOR: "1" }), true);
  assert.equal(useColor({ isTTY: false }, { FORCE_COLOR: "" }), true);
  assert.equal(useColor({ isTTY: true }, { FORCE_COLOR: "0" }), false);
  assert.equal(useColor({ isTTY: true }, { TERM: "dumb" }), false);
});

test("doctor piped prints no colour codes and ends with the count line; FORCE_COLOR colours it, and NO_COLOR beats FORCE_COLOR", () => {
  const bin = binDir("claude-agent-acp");
  symlinkSync(process.execPath, join(bin, "node"));
  const env = { PATH: bin, HOME: temp("doctor-userhome-"), AGENTFLOWS_HOME: temp("doctor-home-"), T3CODE_HOME: temp("doctor-t3-"), AGENTFLOWS_WORKTREES: temp("doctor-w-") };
  const plain = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], { env, cwd: temp("doctor-cwd-"), encoding: "utf8" });
  assert.doesNotMatch(plain.stdout, /\x1b\[/);
  assert.match(plain.stdout, /^\d+ ok( · \d+ warnings?)?( · \d+ failures?)?$/m);
  const forced = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], { env: { ...env, FORCE_COLOR: "1" }, cwd: temp("doctor-cwd-"), encoding: "utf8" });
  assert.match(forced.stdout, /^\x1b\[32mok/m);
  const off = spawnSync(process.execPath, [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude"], { env: { ...env, FORCE_COLOR: "1", NO_COLOR: "1" }, cwd: temp("doctor-cwd-"), encoding: "utf8" });
  assert.doesNotMatch(off.stdout, /\x1b\[/);
});
