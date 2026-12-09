import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { checkReadiness } from "../src/model/validate.ts";
import { answerQuestion } from "../src/runner/host.ts";
import type { RunDetail } from "../src/model/run.ts";
import { simulate } from "../src/sim/run.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "t3f-wt-"));

const root = new URL("..", import.meta.url).pathname;
const library = loadLibrary(join(root, "flows"));

/**
 * Puts a `gh` that answers with a canned PR and a logging `git` first on PATH, and points TMPDIR at an empty folder;
 * runners started meanwhile inherit all three. `gh pr view` runs its `--jq` through jq, as the real gh does.
 */
function fakeTools() {
  const bin = mkdtempSync(join(tmpdir(), "t3f-bin-"));
  const log = join(bin, "calls.log");
  const git = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
  writeFileSync(join(bin, "pr.json"), JSON.stringify({ number: 5, title: "PR-TITLE", body: "PR-BODY" }));
  // 2,500 two-byte characters between the markers, so a cut by bytes would land in a different place.
  writeFileSync(join(bin, "long-body.json"), JSON.stringify({ number: 5, title: "PR-TITLE", body: `BODY-START${"é".repeat(2500)}BODY-END` }));
  // PR 999 cannot be read; PR 77 has a 22,000 byte diff with two-byte characters in it; PR 88 has a long body.
  const gh = [
    `echo "gh $1 $2 $3" >> "${log}"`,
    `case "$3" in *999*) echo "no such PR" >&2; exit 1 ;; esac`,
    `[ "$2" = view ] && { case "$3" in *88*) f=long-body ;; *) f=pr ;; esac; jq -r "$7" "${bin}/$f.json"; exit; }`,
    `case "$3" in *77*) echo "diff --git a/big.js b/big.js BIG-START"; awk 'BEGIN { for (i = 0; i < 400; i++) printf "+// filler line %04d of a long diff, padded to fifty é\\n", i }'; echo "BIG-END" ;;`,
    `*) printf 'diff --git a/slugify.js b/slugify.js\\n+// PR-ONLY-LINE\\n' ;; esac`,
  ];
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${gh.join("\n")}\n`, { mode: 0o755 });
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "git $*" >> "${log}"\nexec "${git}" "$@"\n`, { mode: 0o755 });
  const temp = mkdtempSync(join(tmpdir(), "t3f-tmp-"));
  const env = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  process.env.PATH = `${bin}:${env.PATH}`;
  process.env.TMPDIR = temp;
  return {
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
    clear: () => writeFileSync(log, ""),
    /** What the commands left in TMPDIR. */
    temp: () => readdirSync(temp).filter((f) => f.startsWith("agentflows-")),
    tempDir: temp,
    restore: () => {
      process.env.PATH = env.PATH;
      if (env.TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = env.TMPDIR;
    },
  };
}

/** Answers each question as it opens, in order. */
function answerer(runsDir: string, runId: string, answers: { step: string; choice: string; reason?: string }[]) {
  const timer = setInterval(() => {
    const file = join(runsDir, runId, "run.json");
    if (!existsSync(file) || !answers.length) return;
    const detail: RunDetail = JSON.parse(readFileSync(file, "utf8"));
    const open = detail.steps.find((s) => s.kind === "ask" && s.status === "running");
    if (open?.name === answers[0].step) {
      const a = answers.shift()!;
      answerQuestion(runsDir, runId, a.step, a.choice, a.reason);
    }
  }, 100);
  return () => clearInterval(timer);
}

test("all flows are ready", () => {
  for (const flow of library.values()) assert.deepEqual(checkReadiness(flow, library), [], flow.id);
});

test("implement chain: plan, approval, build, verify, review loop, PR draft, ship approval", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  // Uncommitted, as `agentflows init` leaves it: git does not carry it into the flow worktree.
  mkdirSync(join(sample, ".agentflows"));
  writeFileSync(join(sample, ".agentflows/project.json"), JSON.stringify({ tickets: { kind: "azure", url: "https://dev.azure.com/o/p" } }));
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  const stop = answerer(runsDir, "r1", [
    { step: "approve-plan", choice: "implement" },
    { step: "approve-ship", choice: "approve" },
  ]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md" }, script, runsDir, "r1");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.deepEqual(detail.run.result, { ending: "ship-approved", message: (detail.run.result as { message: string }).message });
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names, [
    "title/0", "worktree", "has-plan", "plan", "approve-plan", "build", "verify", "review", "review-guard", "build#2", "verify#2", "review#2", "pr-draft", "approve-ship", "ship-approved",
  ].filter((n) => n !== "title/0"));
  const verify = detail.steps.find((s) => s.name === "verify")!.result as { code: number };
  assert.equal(verify.code, 0, "sample repo tests ran for real and passed");
  const worktree = (detail.steps.find((s) => s.name === "worktree")!.result as { output: string }).output.trim();
  assert.ok(worktree.startsWith(process.env.AGENTFLOWS_WORKTREES!) && existsSync(join(worktree, "slugify.js")), worktree);
  assert.match((detail.run.result as { message: string }).message, new RegExp(`Worktree: ${worktree}$`));
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: sample }).toString(), "?? .agentflows/\n", "the checkout itself is untouched");
  const child: RunDetail = JSON.parse(readFileSync(join(runsDir, "r1.review", "run.json"), "utf8"));
  // Steps run in the worktree, which lacks the project file, so the ticket rule points at the main checkout's copy.
  assert.ok(!existsSync(join(worktree, ".agentflows/project.json")));
  for (const step of [detail.steps.find((s) => s.name === "plan"), child.steps.find((s) => s.name === "spec@1")])
    assert.ok(String(step?.detail).includes(`${sample}/.agentflows/project.json`), `${step?.name} reads the tracker from the main checkout`);
  assert.deepEqual(new Set(child.steps.map((s) => s.name)), new Set(["change", "standards@0", "spec@1", "check-standards@0", "check-spec@1", "merge", "report", "verify-findings", "findings"]));
});

test("implement chain: a plan passed in by the calling flow is built without a second plan or approval", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  writeFileSync(join(sample, ".env"), "NPM_AUTH_TOKEN=x\n");
  const stop = answerer(runsDir, "r3", [{ step: "approve-ship", choice: "approve" }]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", message: "Plan: strip punctuation in slugify.js." }, script, runsDir, "r3");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names.slice(0, 3), ["worktree", "has-plan", "build"]);
  assert.ok(!names.includes("plan") && !names.includes("approve-plan"));
  const worktree = (detail.steps.find((s) => s.name === "worktree")!.result as { output: string }).output.trim();
  assert.ok(!existsSync(join(worktree, ".env")), ".env stays out of the new worktree: project.json does not set copyEnv (#133)");
});

test("implement chain: a retry with the approved plan and an earlier worktree builds there without making another", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const worktree = join(process.env.AGENTFLOWS_WORKTREES!, "earlier");
  execFileSync("git", ["worktree", "add", "-q", "-b", "flows/earlier", worktree], { cwd: sample });
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  const stop = answerer(runsDir, "r4", [{ step: "approve-ship", choice: "approve" }]);
  const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", message: "Plan: strip punctuation.", worktree }, script, runsDir, "r4");
  stop();
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.deepEqual(names.slice(0, 2), ["has-plan", "build"]);
  assert.ok(!names.includes("worktree") && !names.includes("plan"));
  assert.equal(execFileSync("git", ["worktree", "list"], { cwd: sample }).toString().trim().split("\n").length, 2, "no third worktree");
});

test("a replay after a crash reuses journaled steps and keeps step names", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const script = { agents: { prs: [{ exit: "done", message: "p", delayMs: 5 }], board: [{ exit: "done", message: "b", delayMs: 5 }], bugs: [{ exit: "done", message: "g", delayMs: 5 }], digest: [{ exit: "done", message: "d", delayMs: 5 }] } };
  // First runner: runs until the question, then is killed.
  const first = simulate("morning-digest", library, {}, script, runsDir, "r2");
  const runFile = join(runsDir, "r2", "run.json");
  while (!existsSync(runFile) || JSON.parse(readFileSync(runFile, "utf8")).run.status !== "waiting") await new Promise((r) => setTimeout(r, 50));
  process.kill(JSON.parse(readFileSync(join(runsDir, "r2", "lock"), "utf8")).pid, "SIGKILL");
  await first;
  const mid: RunDetail = JSON.parse(readFileSync(runFile, "utf8"));
  assert.equal(mid.run.status, "waiting");
  assert.deepEqual(mid.steps.filter((s) => s.status === "completed").map((s) => s.name).sort(), ["board@1", "bugs@2", "digest", "gathered", "prs@0"]);
  // Second runner: same run id, fresh script counters; completed agents must not run again.
  const replayScript = { agents: {} };
  const stop = answerer(runsDir, "r2", [{ step: "choose", choice: "bug", reason: "BUG-1" }]);
  const second = await simulate("morning-digest", library, {}, replayScript, runsDir, "r2");
  stop();
  assert.equal(second.run.status, "completed", String(second.run.detail));
  assert.equal((second.run.result as { ending: string }).ending, "focus-chosen");
});

test("the other flows run to an ending in the simulator, with a title that says what the run is about", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const repo = join(mkdtempSync(join(tmpdir(), "t3f-pr-")), "repo");
  mkdirSync(repo);
  const tools = fakeTools();
  t.after(tools.restore);
  const cases: [string, Record<string, string>, { step: string; choice: string; reason?: string }[], string, string?][] = [
    ["two-axis-review", { project: sample, ticket: "TICKET-1" }, [], "clean"],
    ["verify-ticket", { workItem: "4242", project: "/tmp" }, [], "reported"],
    ["morning-digest", {}, [{ step: "choose", choice: "review", reason: "#40" }], "focus-chosen"],
    ["pr-review", { project: repo, pr: "https://ghe.example.com/o/r/pull/123" }, [], "clean", "PR review: PR #123 · repo"],
    ["ticket-to-fix", { project: "/tmp/repo", ticket: "4242", verify: "npm test" }, [{ step: "decide", choice: "drop" }], "dropped", "Ticket to fix: 4242 · repo"],
  ];
  for (const [id, input, answers, ending, title] of cases) {
    tools.clear();
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const script = JSON.parse(readFileSync(join(root, `sims/${id}.sim.json`), "utf8"));
    for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
    const stop = answerer(runsDir, id, answers);
    const detail = await simulate(id, library, input, script, runsDir, id);
    stop();
    assert.equal(detail.run.status, "completed", `${id}: ${detail.run.detail}`);
    assert.equal((detail.run.result as { ending: string }).ending, ending, id);
    if (title) assert.equal(detail.run.title, title);
    if (id === "pr-review") assert.deepEqual(tools.calls().filter((c) => / diff/.test(c)), [`gh pr diff ${input.pr}`], "pr-review reads its PR, not the local diff");
  }
});

test("two-axis-review reads a given PR with gh and never the local diff, and every reviewing step gets the change it read (#81)", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  writeFileSync(join(sample, "slugify.js"), `${readFileSync(join(sample, "slugify.js"), "utf8")}// LOCAL-ONLY-LINE\n`);
  const script = JSON.parse(readFileSync(join(root, "sims/two-axis-review.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
  const tools = fakeTools();
  t.after(tools.restore);
  for (const [pr, seen, unseen, read] of [
    ["https://github.com/o/r/pull/5", "PR-ONLY-LINE", "LOCAL-ONLY-LINE", ["gh pr view https://github.com/o/r/pull/5", "gh pr diff https://github.com/o/r/pull/5"]],
    ["https://ghe.example.com/my-org/r.js/pull/12/", "PR-ONLY-LINE", "LOCAL-ONLY-LINE", ["gh pr view https://ghe.example.com/my-org/r.js/pull/12/", "gh pr diff https://ghe.example.com/my-org/r.js/pull/12/"]],
    ["#5", "PR-BODY", "LOCAL-ONLY-LINE", ["gh pr view 5", "gh pr diff 5"]],
    ["", "LOCAL-ONLY-LINE", "PR-ONLY-LINE", ["git --no-pager diff --no-ext-diff HEAD --", "git status --porcelain"]],
  ] as const) {
    tools.clear();
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const detail = await simulate("two-axis-review", library, { project: sample, ticket: "TICKET.md", pr }, script, runsDir, "r");
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.deepEqual(tools.calls(), read, `pr "${pr}": the change is read one way only`);
    const change = (detail.steps.find((s) => s.name === "change")!.result as { output: string }).output;
    assert.ok(change.includes(seen) && !change.includes(unseen), `pr "${pr}": ${change}`);
    assert.doesNotMatch(change, /\[cut/, `pr "${pr}": a short change is not cut`);
    assert.deepEqual(tools.temp(), [], `pr "${pr}": a change shown whole leaves no temp folder (#95)`);
    // A step's detail keeps the first 2,000 characters of its brief, which ends before an axis's incoming message.
    for (const name of ["check-standards@0", "check-spec@1", "verify-findings"]) {
      const brief = String(detail.steps.find((s) => s.name === name)?.detail);
      assert.ok(brief.includes(seen) && !brief.includes(unseen), `pr "${pr}": ${name} gets the change that was read`);
    }
  }
  const flow = library.get("two-axis-review")!;
  assert.deepEqual(flow.start, ["change"]);
  for (const axis of ["standards", "spec"]) assert.deepEqual(flow.edges.filter((e) => e.to === axis), [{ from: "change", exit: "pass", to: axis }]);
});

// #154 end to end, with no GHE instance: a gh stub on PATH records the host and repo each call was for. A link names its own;
// a bare number is for the repo behind the cwd's origin, as gh resolves it, and GH_HOST is the host gh falls back to.
test("two-axis-review reads a GitHub Enterprise PR, by link or by bare number, from the PR's own host and repo (#154)", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  execFileSync("git", ["remote", "add", "origin", "git@ghe.example.com:team/app.git"], { cwd: sample });
  const script = JSON.parse(readFileSync(join(root, "sims/two-axis-review.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
  const bin = mkdtempSync(join(tmpdir(), "t3f-bin-"));
  const log = join(bin, "calls.log");
  const gh = [
    `target=$3; case "$target" in https://*) where=\${target#https://}; where=\${where%/pull/*} ;; *) where=$(git remote get-url origin | sed -E 's#^git@([^:]+):#\\1/#; s#\\.git$##') ;; esac`,
    `echo "gh $1 $2 $3 -> $where (GH_HOST=$GH_HOST)" >> "${log}"`,
    `[ "$2" = view ] && { echo "PR #12: GHE-TITLE"; exit 0; }`,
    `printf 'diff --git a/slugify.js b/slugify.js\\n+// GHE-PR-LINE\\n'`,
  ];
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${gh.join("\n")}\n`, { mode: 0o755 });
  const saved = { path: process.env.PATH, host: process.env.GH_HOST };
  process.env.PATH = `${bin}:${saved.path}`;
  process.env.GH_HOST = "ghe.example.com";
  t.after(() => {
    process.env.PATH = saved.path;
    if (saved.host === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = saved.host;
  });
  for (const [pr, where] of [
    ["https://ghe.example.com/team/app/pull/12", "ghe.example.com/team/app"],
    ["https://acme.ghe.com/o/r/pull/12", "acme.ghe.com/o/r"],
    ["#12", "ghe.example.com/team/app"],
  ]) {
    writeFileSync(log, "");
    const detail = await simulate("two-axis-review", library, { project: sample, ticket: "TICKET.md", pr }, script, mkdtempSync(join(tmpdir(), "t3f-runs-")), "r");
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    const number = pr.replace(/^#/, "");
    assert.deepEqual(readFileSync(log, "utf8").split("\n").filter(Boolean), [`gh pr view ${number} -> ${where} (GH_HOST=ghe.example.com)`, `gh pr diff ${number} -> ${where} (GH_HOST=ghe.example.com)`], pr);
    const change = (detail.steps.find((s) => s.name === "change")!.result as { output: string }).output;
    assert.ok(change.startsWith("PR #12: GHE-TITLE") && change.includes("GHE-PR-LINE"), change);
  }
});

test("two-axis-review stops when the change cannot be read, and never hands a shell hostile input (#81)", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const script = JSON.parse(readFileSync(join(root, "sims/two-axis-review.sim.json"), "utf8"));
  const tools = fakeTools();
  t.after(tools.restore);
  for (const [input, read] of [
    [{ pr: "https://github.com/o/r/pull/999" }, ["gh pr view https://github.com/o/r/pull/999"]],
    [{ pr: "x'; echo INJECTED > pwned.txt; '" }, []],
    [{ pr: "--repo=evil/x" }, []],
    [{ base: "--output=outfile.txt" }, []],
    [{ base: "HEAD'; touch pwned.txt; '" }, ["git --no-pager diff --no-ext-diff HEAD'; touch pwned.txt; ' --"]],
    // grep -x matches line by line, so a second line must not carry an option past the check (#94).
    [{ pr: "--repo=evil/x\n5" }, []],
    [{ pr: "5\n--repo=evil/x" }, []],
    [{ pr: "5\r--repo=evil/x" }, []],
    [{ base: "HEAD\n--output=outfile.txt" }, []],
    [{ base: "HEAD\r--output=outfile.txt" }, []],
    // #95: only https://<host>/<owner>/<repo>/pull/<n> is a link.
    [{ pr: "http://github.com/o/r/pull/5" }, []],
    [{ pr: "https://github.com/o/r/x/pull/5" }, []],
    [{ pr: "https://github.com/o/pull/5" }, []],
    [{ pr: "https://github.com/o/r/pull/5?x=1" }, []],
    [{ pr: "https://github.com/o/r/pull/5#top" }, []],
    [{ pr: "https://me@github.com/o/r/pull/5" }, []],
    [{ pr: "https://github.com:8443/o/r/pull/5" }, []],
    [{ pr: "https://git hub.com/o/r/pull/5" }, []],
    [{ pr: "https://github.com/o/r/pull/5x" }, []],
    [{ pr: "file:///etc/pull/5" }, []],
  ] as const) {
    tools.clear();
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const detail = await simulate("two-axis-review", library, { project: sample, ticket: "TICKET.md", ...input }, script, runsDir, "r");
    assert.equal(detail.run.status, "stopped", JSON.stringify(input));
    assert.deepEqual(detail.steps.map((s) => s.name), ["change"], JSON.stringify(input));
    assert.deepEqual(tools.calls(), read, JSON.stringify(input));
    assert.deepEqual(tools.temp(), [], `${JSON.stringify(input)}: a change that was not read leaves no temp folder (#95)`);
    if ("pr" in input && !read.length && !/[\r\n]/.test(input.pr)) assert.match((detail.steps[0].result as { output: string }).output, /pr is not a PR number or link/, JSON.stringify(input));
  }
  assert.ok(!existsSync(join(sample, "pwned.txt")) && !existsSync(join(sample, "outfile.txt")));
});

test("implement chain: a hostile base makes no worktree and runs nothing in the project (#94)", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  const worktrees = () => execFileSync("git", ["worktree", "list"], { cwd: sample }).toString();
  const before = worktrees();
  // Values git refuses as a ref stop at the worktree step; a leading dash or a second line stops before it.
  for (const [base, steps] of [
    ["$(touch pwned.txt)", ["worktree"]],
    ["`touch pwned.txt`", ["worktree"]],
    ["HEAD; touch pwned.txt", ["worktree"]],
    ["HEAD'; touch pwned.txt; '", ["worktree"]],
    ['HEAD"; touch pwned.txt; "', ["worktree"]],
    ["HEAD\ntouch pwned.txt", []],
    ["HEAD\rtouch pwned.txt", []],
    ["HEAD\ttouch pwned.txt", []],
    ["--orphan=pwned", []],
    [" -b pwned", []],
    ["  ", []],
  ] as const) {
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", base }, script, runsDir, "r");
    assert.equal(detail.run.status, "stopped", JSON.stringify(base));
    assert.deepEqual(detail.steps.map((s) => s.name), steps, JSON.stringify(base));
    assert.match(String(detail.run.detail), steps.length ? /could not create a worktree/ : /base is not a ref/, JSON.stringify(base));
  }
  assert.ok(!existsSync(join(sample, "pwned.txt")) && !existsSync(join(process.env.AGENTFLOWS_WORKTREES!, "pwned.txt")));
  assert.equal(worktrees(), before);
  assert.doesNotMatch(execFileSync("git", ["branch", "--list"], { cwd: sample }).toString(), /pwned/);
});

test("implement chain: an explicit base, slashed or relative, is where the worktree starts (#94)", async () => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: sample }).toString().trim();
  git("tag", "release/v1");
  git("commit", "-q", "--allow-empty", "-m", "after the tag");
  const tagged = git("rev-parse", "release/v1");
  assert.notEqual(git("rev-parse", "HEAD"), tagged);
  const script = JSON.parse(readFileSync(join(root, "sims/implement-chain.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 10;
  for (const base of ["release/v1", "HEAD~1"]) {
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const stop = answerer(runsDir, "r", [{ step: "approve-plan", choice: "abandon" }]);
    const detail = await simulate("implement-chain", library, { project: sample, ticket: "TICKET.md", base }, script, runsDir, "r");
    stop();
    assert.equal(detail.run.status, "completed", `${base}: ${detail.run.detail}`);
    assert.deepEqual(detail.steps.map((s) => s.name).slice(0, 2), ["worktree", "has-plan"], base);
    const worktree = (detail.steps.find((s) => s.name === "worktree")!.result as { output: string }).output.trim();
    assert.ok(worktree.startsWith(process.env.AGENTFLOWS_WORKTREES!) && existsSync(join(worktree, "slugify.js")), worktree);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree }).toString().trim(), tagged, `${base}: the worktree starts at the base`);
  }
});

test("two-axis-review marks a long change as cut, in bytes, and names the per-run file that holds all of it (#81, #95)", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const script = JSON.parse(readFileSync(join(root, "sims/two-axis-review.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
  const tools = fakeTools();
  t.after(tools.restore);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await simulate("two-axis-review", library, { project: sample, ticket: "TICKET.md", pr: "77" }, script, runsDir, "r");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const output = (detail.steps.find((s) => s.name === "change")!.result as { output: string }).output;
  assert.ok(output.startsWith("PR #5: PR-TITLE") && output.includes("BIG-START") && !output.includes("BIG-END"), output.slice(0, 200));
  const cut = /\[cut: the first 7000 of (\d+) bytes; the whole change is in (\S+)\]\n$/.exec(output);
  assert.ok(cut, output.slice(-300));
  const whole = readFileSync(cut[2]);
  assert.equal(whole.length, Number(cut[1]), "the count is in bytes");
  assert.notEqual(whole.toString("utf8").length, whole.length, "the diff holds multi-byte characters, so bytes and characters differ");
  assert.ok(whole.includes("BIG-START") && whole.includes("BIG-END"));
  // The file sits alone in its own folder under TMPDIR, so one run's change never lands in another's file.
  assert.equal(dirname(dirname(cut[2])), tools.tempDir);
  assert.match(basename(dirname(cut[2])), /^agentflows-change\./);
  assert.deepEqual(tools.temp(), [basename(dirname(cut[2]))]);
});

test("two-axis-review marks a long PR body as cut at 2,000 characters, the way it marks a long diff (#95)", async (t) => {
  const sample = execFileSync(join(root, "scripts/make-sample-repo.sh"), [mkdtempSync(join(tmpdir(), "t3f-repo-"))]).toString().trim();
  const script = JSON.parse(readFileSync(join(root, "sims/two-axis-review.sim.json"), "utf8"));
  for (const list of Object.values(script.agents) as { delayMs?: number }[][]) for (const a of list) a.delayMs = 5;
  const tools = fakeTools();
  t.after(tools.restore);
  const detail = await simulate("two-axis-review", library, { project: sample, ticket: "TICKET.md", pr: "88" }, script, mkdtempSync(join(tmpdir(), "t3f-runs-")), "r");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const output = (detail.steps.find((s) => s.name === "change")!.result as { output: string }).output;
  assert.ok(output.startsWith(`PR #5: PR-TITLE\n\nBODY-START${"é".repeat(1990)}\n[cut: the first 2000 of 2518 characters of the PR body]\n`), output.slice(0, 200));
  assert.ok(!output.includes("BODY-END") && output.includes("PR-ONLY-LINE"), "the diff follows the cut body");
  assert.deepEqual(tools.temp(), [], "the change fit, so no temp folder is left");
});

// #95: render used to leave `{{x|shh}}` in the command as written; now the run stops before any shell runs it.
test("a command with an unknown template filter stops the run and runs nothing", async () => {
  const project = mkdtempSync(join(tmpdir(), "t3f-filter-"));
  const flow = {
    format: "agentflows/v1",
    id: "bad-filter",
    name: "Bad filter",
    version: 1,
    inputs: [{ id: "x", description: "X" }],
    start: ["run"],
    nodes: [
      { id: "run", kind: "command", name: "Run", command: "touch ran.txt {{input.x|shh}}", cwd: project },
      { id: "done", kind: "end", name: "Done" },
    ],
    edges: [{ from: "run", exit: "pass", to: "done" }, { from: "run", exit: "fail", to: "done" }],
  };
  const detail = await simulate("bad-filter", new Map([["bad-filter", flow as never]]), { x: "y" }, { agents: {} } as never, mkdtempSync(join(tmpdir(), "t3f-runs-")), "r");
  // A step that throws pauses the run, as any runner error does, with the error as the run's detail.
  assert.equal(detail.run.status, "paused", JSON.stringify(detail.run));
  assert.match(String(detail.run.detail), /unknown template filter "\|shh" in \{\{input\.x\|shh\}\}/);
  assert.ok(!existsSync(join(project, "ran.txt")), "the command never ran");
});

// #162: ci-gate maps `agentflows checks --wait`'s exit codes to its three endings. A stand-in `agentflows` exits as the real one would.
test("ci-gate ends Pass, Fail or Timeout from agentflows checks --wait, and hands the shell its inputs quoted", async (t) => {
  const bin = mkdtempSync(join(tmpdir(), "t3f-bin-"));
  const log = join(bin, "calls.log");
  const fake = [
    `printf '%s\\n' "$*" >> "${log}"`,
    `case "$2" in`,
    `  pass) echo "checks: passing" ;;`,
    `  fail) printf 'checks: failing\\nci\\tfailure\\thttps://ci.invalid/1\\n'; exit 1 ;;`,
    `  none) echo "checks: none"; exit 3 ;;`,
    `  slow) printf 'checks: timeout\\nci\\tin_progress\\n'; exit 4 ;;`,
    `  *) echo "Not a PR number, PR link, branch or SHA" >&2; exit 3 ;;`,
    `esac`,
  ];
  writeFileSync(join(bin, "agentflows"), `#!/bin/sh\n${fake.join("\n")}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => void (process.env.PATH = path));
  const project = mkdtempSync(join(tmpdir(), "t3f-repo-"));
  for (const [pr, ending] of [["pass", "pass"], ["fail", "fail"], ["none", "fail"], ["slow", "timeout"], ["x'; touch pwned.txt; '", "fail"]]) {
    const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
    const detail = await simulate("ci-gate", library, { project, pr, timeout: "2h" }, { agents: {} }, runsDir, "r");
    assert.equal(detail.run.status, "completed", `${pr}: ${detail.run.detail}`);
    assert.equal((detail.run.result as { ending: string }).ending, ending, pr);
  }
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => l.split(" ").slice(-4).join(" ")).slice(0, 4), ["pass --wait --timeout 2h", "fail --wait --timeout 2h", "none --wait --timeout 2h", "slow --wait --timeout 2h"]);
  assert.ok(!existsSync(join(project, "pwned.txt")));
});
