// scripts/sentinel.sh, scripts/agent-review.sh and scripts/merge-gate.sh, the review and merge-gate checks from
// docs/agents/pr-reviews.md and merging.md, run against a fake `gh` that serves fixed API answers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after } from "node:test";

const scripts = new URL("../scripts/", import.meta.url).pathname;
const agentDocs = new URL("../docs/agents/", import.meta.url).pathname;
const sha = "1234567890abcdef1234567890abcdef12345678";

// The fake gh serves `gh api <path>` from fixtures[<path>], `gh pr view <n>` from fixtures["pr"] and
// `gh pr diff <n>` from fixtures["diff"], applying --jq with `jq -r` as gh does. A missing fixture is a failing call.
const fakeDirs: string[] = [];
after(() => {
  for (const dir of fakeDirs) rmSync(dir, { recursive: true, force: true });
});
const fakeGh = (fixtures: Record<string, unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-review-scripts-"));
  fakeDirs.push(dir);
  const names: Record<string, string> = {};
  Object.entries(fixtures).forEach(([key, value], i) => {
    names[key] = `f${i}`;
    writeFileSync(join(dir, `f${i}`), typeof value === "string" ? value : JSON.stringify(value));
  });
  const lookup = Object.entries(names)
    .map(([key, file]) => `    ${JSON.stringify(key)}) f=${file} ;;`)
    .join("\n");
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
jqf=""; args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  [ "\${args[i]}" = --jq ] && jqf=\${args[i+1]}
  [ "\${args[i]}" = --input ] && cp "\${args[i+1]}" "${dir}/posted.json"
done
case "$1 $2" in
  "api graphql") key=graphql ;;
  "api "*) for a in "\${@:2}"; do case $a in -*) ;; *) key=$a; break ;; esac; done ;;
  "pr view") key="pr $3" ;;
  "pr diff") key=diff ;;
  *) echo "fake gh: unexpected call: $*" >&2; exit 1 ;;
esac
f=""
case $key in
${lookup}
esac
# "pr <n>" falls back to the one "pr" answer.
if [ -z "$f" ] && [ "\${key% *}" = pr ]; then key=pr; case $key in
${lookup}
esac; fi
[ -n "$f" ] || { echo "fake gh: no answer for $key" >&2; exit 1; }
if [ -n "$jqf" ]; then jq -r "$jqf" "${dir}/$f"; else cat "${dir}/$f"; fi
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  return dir;
};

const run = (fixtures: Record<string, unknown>, script: string, ...args: string[]) => runIn(fixtures, {}, script, ...args);
// The fake gh copies the file a call sends with --input to <dir>/posted.json.
const runIn = (fixtures: Record<string, unknown>, env: Record<string, string>, script: string, ...args: string[]) => {
  const dir = fakeGh(fixtures);
  const result = spawnSync(join(scripts, script), args, {
    encoding: "utf8",
    env: { ...process.env, T3CODE_THREAD_ID: "", ...env, PATH: `${dir}${delimiter}${process.env.PATH}` },
  });
  return { status: result.status, out: result.stdout.trim(), err: result.stderr, dir };
};

const route = (diff: string | undefined, body: string | undefined) => {
  const fixtures: Record<string, unknown> = {};
  if (diff !== undefined) fixtures.diff = diff;
  if (body !== undefined) fixtures.pr = { body };
  const result = run(fixtures, "merge-gate.sh", "route", "7");
  assert.equal(result.status, 0, result.err);
  return result.out;
};

test("route reads the Door line in Merge Danger", () => {
  assert.equal(route("src/a.ts\n", "## Summary\nx\n\n## Merge Danger\n**Door:** two-way\nwhy"), "two-way");
  assert.equal(route("src/a.ts\n", "## Merge Danger\n**Door:** `two-way`"), "two-way");
  assert.equal(route("src/a.ts\n", "## Merge Danger\n**Door:** One-way: the flow format"), "one-way: the flow format");
  assert.equal(route("src/a.ts\n", "## Merge Danger\n**Door:** two-way\n## Merge Danger\n**Door:** one-way"), "two-way");
});

test("route sends a PR with no Door line in Merge Danger back to the author", () => {
  const back = "no Door line: back to the author";
  assert.equal(route("src/a.ts\n", "## Summary\n**Door:** two-way\n## Merge Danger\nnone"), back);
  assert.equal(route("src/a.ts\n", "## Merge Danger\n**Door:** maybe"), back);
  assert.equal(route("src/a.ts\n", undefined), back);
});

test("route holds a PR that touches a door path, whatever its Door line says", () => {
  const doors = "src/model/flow.ts\nsrc/model/validate.ts\nsrc/model/run.ts\nsrc/runtime/interpreter.ts\nsrc/runner/runner.ts\nsrc/runner/host.ts\nsrc/runner/agents.ts\nsrc/server/runner-folders.ts\nsrc/home.ts\n.github/workflows/ci.yml\ndocs/adr/0001-x.md\nsentinel.config.yaml\n";
  assert.equal(route(`README.md\n${doors}`, "## Merge Danger\n**Door:** two-way"), `one-way: ${doors.trim().split("\n").join(", ")}`);
  assert.equal(route("docs/agents/workflow.md\nsentinel.config.yaml.bak\nsrc/model/flowx.ts\n", "## Merge Danger\n**Door:** two-way"), "two-way");
});

test("route holds a PR whose Door line says one-way, even when it touches no door path", () => {
  assert.equal(route("src/a.ts\n", "## Merge Danger\n**Door:** one-way"), "one-way:");
});

// The One-way doors table in docs/agents/ and the `doors` regex in merge-gate.sh must list the same paths.
test("route holds a PR that touches any path in the One-way doors table", () => {
  const doc = readdirSync(agentDocs)
    .filter((name) => name.endsWith(".md"))
    .map((name) => readFileSync(join(agentDocs, name), "utf8"))
    .find((text) => text.includes("| Door | Paths |"));
  assert.ok(doc, "no One-way doors table in docs/agents/");
  const rows = doc.split("| Door | Paths |")[1].split("\n").slice(2);
  const paths = rows
    .slice(0, rows.findIndex((line) => !line.startsWith("|")))
    .filter((line) => !(line.split("|")[2] ?? "").trim().startsWith("none"))
    .flatMap((line) => [...(line.split("|")[2] ?? "").replace(/\([^)]*\)/g, "").matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  assert.ok(paths.length >= 16, `only ${paths.length} paths read from the table`);
  // Every script the merge gate runs from its origin/main checkout is itself a door.
  const gateScripts = new Set(
    readdirSync(agentDocs)
      .filter((name) => name.endsWith(".md"))
      .flatMap((name) => [...readFileSync(join(agentDocs, name), "utf8").matchAll(/"\$gate"\/(scripts\/[\w.-]+)/g)].map((m) => m[1]))
      // sweep.sh and post-local-review.sh run from the checkout too, but decide no merge: sweep.sh only lists idle PRs
      // and issues, and post-local-review.sh posts a review whose threads the merger checks itself.
      .filter((script) => script !== "scripts/sweep.sh" && script !== "scripts/post-local-review.sh"),
  );
  assert.ok(gateScripts.size >= 3, `only ${gateScripts.size} gate scripts found in docs/agents/`);
  for (const script of gateScripts) assert.ok(paths.includes(script), `${script} runs in the merge gate but isn't in the One-way doors table`);
  for (const path of paths) {
    const file = path.endsWith("/") ? `${path}x.yml` : path;
    assert.equal(route(`README.md\n${file}\n`, "## Merge Danger\n**Door:** two-way"), `one-way: ${file}`, path);
  }
});

test("the docs run every merge-gate script from the origin/main checkout, never from the working one", () => {
  for (const name of readdirSync(agentDocs).filter((n) => n.endsWith(".md"))) {
    const plain = readFileSync(join(agentDocs, name), "utf8").match(/(?<![/"])scripts\/(sentinel|agent-review|merge-gate|sweep|post-local-review)\.sh [a-z<0-9]+/g);
    assert.equal(plain, null, `${name} runs ${plain?.join(", ")} without "$gate"`);
  }
});

test("route holds a PR whose diff it can't read", () => {
  assert.equal(route(undefined, "## Merge Danger\n**Door:** two-way"), "one-way: (diff unreadable)");
});

const sentinelRuns = `repos/adamTrz/agentflows/commits/${sha}/check-runs?check_name=Apex%20Sentinel&per_page=100`;
const checkRun = (id: number, slug: string, status: string, conclusion: string | null) => ({ id, name: "Apex Sentinel", app: { slug }, status, conclusion, output: { title: "t" } });

test("sentinel.sh ok passes only the newest Sentinel App run, when it completed with success", () => {
  const ok = (runs: unknown[]) => run({ [sentinelRuns]: { check_runs: runs } }, "sentinel.sh", "ok", sha).out;
  assert.equal(ok([checkRun(1, "apex-sentinel-staging", "completed", "failure"), checkRun(2, "apex-sentinel-staging", "completed", "success")]), "ok");
  assert.equal(ok([checkRun(2, "apex-sentinel-staging", "completed", "success"), checkRun(3, "apex-sentinel-staging", "in_progress", null)]), "Apex Sentinel not passed on 1234567: in_progress/null");
  assert.equal(ok([checkRun(9, "someone-else", "completed", "success")]), "Apex Sentinel not passed on 1234567: no run");
  assert.equal(run({}, "sentinel.sh", "ok", sha).out, "Apex Sentinel not passed on 1234567: check runs unreadable");
});

test("merge-gate.sh ci needs verify and verify-node24 green on the head", () => {
  const ci = (runs: unknown[]) => run({ [`repos/adamTrz/agentflows/commits/${sha}/check-runs`]: { check_runs: runs } }, "merge-gate.sh", "ci", sha).out;
  assert.equal(ci([{ name: "verify", conclusion: "success" }, { name: "verify-node24", conclusion: "success" }, { name: "verify", conclusion: "skipped" }]), "ok");
  assert.equal(ci([{ name: "verify", conclusion: "success" }, { name: "verify-node24", conclusion: "failure" }]), "CI not green on 1234567");
  assert.equal(ci([]), "CI not green on 1234567");
  assert.equal(ci([{ name: "verify", conclusion: "skipped" }, { name: "verify-node24", conclusion: "skipped" }]), "CI not green on 1234567");
  assert.equal(ci([{ name: "verify", conclusion: null }]), "CI not green on 1234567");
  assert.equal(run({}, "merge-gate.sh", "ci", sha).out, "CI not green on 1234567");
});

test("merge-gate.sh code-owner succeeds only when GitHub wants a review and verify and pr-title passed", () => {
  const codeOwner = (decision: string | undefined, runs: unknown[] | undefined) => {
    const fixtures: Record<string, unknown> = {};
    if (decision !== undefined) fixtures.pr = { reviewDecision: decision };
    if (runs !== undefined) fixtures[`repos/adamTrz/agentflows/commits/${sha}/check-runs`] = { check_runs: runs };
    return run(fixtures, "merge-gate.sh", "code-owner", "7", sha).status;
  };
  const green = [{ name: "verify", conclusion: "success" }, { name: "pr-title", conclusion: "success" }, { name: "verify", conclusion: "skipped" }];
  assert.equal(codeOwner("REVIEW_REQUIRED", green), 0);
  assert.notEqual(codeOwner("APPROVED", green), 0);
  assert.notEqual(codeOwner("REVIEW_REQUIRED", [{ name: "verify", conclusion: "success" }, { name: "pr-title", conclusion: "failure" }]), 0);
  assert.notEqual(codeOwner("REVIEW_REQUIRED", [{ name: "verify", conclusion: "success" }]), 0);
  assert.notEqual(codeOwner("REVIEW_REQUIRED", undefined), 0);
  assert.notEqual(codeOwner(undefined, green), 0);
  assert.notEqual(run({}, "merge-gate.sh", "code-owner", "7").status, 0);
});

test("merge-gate.sh held is true only while the newest One-way door comment names the head", () => {
  const held = (head: string) => run({ pr: { headRefOid: head, comments: [{ author: { login: "adamTrz" }, body: "One-way door: x. Held at 1234567." }] } }, "merge-gate.sh", "held", "7").out;
  assert.equal(held(sha), "true");
  assert.equal(held("abcdef1234567890abcdef1234567890abcdef12"), "false");
});

test("agent-review.sh reviewed lists CI round SHAs, then local reviews; failures counts since the last round", () => {
  const comments = [
    { user: { login: "github-actions[bot]" }, body: `<!-- agent-review round=1 sha=${sha} -->\nsummary` },
    { user: { login: "adamTrz" }, body: "<!-- agent-review round=2 sha=abcdef1234567890abcdef1234567890abcdef12 --> not the workflow" },
    { user: { login: "github-actions[bot]" }, body: "Agent review round 2 failed: x" },
    { user: { login: "github-actions[bot]" }, body: "Agent review round 2 failed: y" },
  ];
  const fixtures = {
    "repos/adamTrz/agentflows/issues/7/comments": comments,
    "repos/adamTrz/agentflows/pulls/7/reviews": [{ body: "Local review of x by t", commit_id: "fedcba" }, { body: null, commit_id: "nope" }],
  };
  assert.equal(run(fixtures, "agent-review.sh", "reviewed", "7").out, `${sha}\nfedcba`);
  assert.equal(run(fixtures, "agent-review.sh", "failures", "7").out, "2");
  assert.equal(run(fixtures, "agent-review.sh", "last-comment", "7").out, "Agent review round 2 failed: y");
});

test("each script refuses an unknown command", () => {
  for (const script of ["sentinel.sh", "agent-review.sh", "merge-gate.sh", "sweep.sh"]) {
    assert.notEqual(run({}, script, "nope", "7").status, 0, script);
  }
});

// scripts/post-local-review.sh, the local review poster from docs/agents/merging.md#local-review.
const other = "abcdef1234567890abcdef1234567890abcdef12";
const fixtures = (head: string, reviewedHead: string) => ({
  pr: { headRefOid: head },
  "repos/adamTrz/agentflows/issues/7/comments": [],
  "repos/adamTrz/agentflows/pulls/7/reviews": [{ body: `Local review of ${reviewedHead} by review delegate (m), independent of author and merger.`, commit_id: reviewedHead }],
});
const bodyFile = (text: string) => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-local-review-"));
  fakeDirs.push(dir);
  writeFileSync(join(dir, "body.md"), text);
  return join(dir, "body.md");
};
const flags = ["--head", sha, "--model", "claude-sonnet-5-5", "--author-thread", "author-1", "--merger-thread", "merger-1"];
const post = (body: string, opts: { env?: Record<string, string>; head?: string; extra?: string[] } = {}) =>
  runIn(fixtures(opts.head ?? sha, sha), opts.env ?? { T3CODE_THREAD_ID: "reviewer-1" }, "post-local-review.sh", "7", bodyFile(body), ...flags, ...(opts.extra ?? []));

test("post-local-review.sh posts a COMMENT review on the head that agent-review.sh reviewed then lists", () => {
  const result = post("No findings.");
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out, `posted ${sha}`);
  const posted = JSON.parse(readFileSync(join(result.dir, "posted.json"), "utf8"));
  assert.equal(posted.commit_id, sha);
  assert.equal(posted.event, "COMMENT");
  assert.deepEqual(posted.comments, []);
  assert.equal(
    posted.body,
    `Local review of ${sha} by review delegate (claude-sonnet-5-5), independent of author and merger.\nReviewing thread: reviewer-1. Author thread: author-1. Merger thread: merger-1.\n\nNo findings.`,
  );
});

test("post-local-review.sh sends inline findings, and --thread names the reviewing thread", () => {
  const comments = bodyFile(JSON.stringify([{ path: "docs/x.md", line: 3, body: "finding" }]));
  const result = post("One finding.", { env: {}, extra: ["--thread", "reviewer-2", "--comments", comments] });
  assert.equal(result.status, 0, result.err);
  const posted = JSON.parse(readFileSync(join(result.dir, "posted.json"), "utf8"));
  assert.deepEqual(posted.comments, [{ path: "docs/x.md", line: 3, body: "finding" }]);
  assert.match(posted.body, /^Local review of .*\nReviewing thread: reviewer-2\./);
});

test("post-local-review.sh refuses an empty body, a path in place of a body, or the line it writes itself", () => {
  for (const body of ["", "  \n\n", "/tmp/review.md", "/tmp/my review.md", "./review", "docs/review.md", "Local review of x by me"]) {
    const result = post(body);
    assert.equal(result.status, 2, JSON.stringify(body));
    assert.equal(existsSync(join(result.dir, "posted.json")), false, JSON.stringify(body));
  }
});

test("post-local-review.sh refuses a model or thread id with a newline, a control character or outer whitespace", () => {
  const bad: [string, string][] = [
    ["--model", "x)\nInjected"],
    ["--model", "m\u0007"],
    ["--author-thread", "author-1 "],
    ["--merger-thread", " merger-1"],
  ];
  for (const [flag, value] of bad) {
    const args = [...flags];
    args[args.indexOf(flag) + 1] = value;
    const result = runIn(fixtures(sha, sha), { T3CODE_THREAD_ID: "reviewer-1" }, "post-local-review.sh", "7", bodyFile("No findings."), ...args);
    assert.equal(result.status, 2, `${flag} ${JSON.stringify(value)}`);
    assert.equal(existsSync(join(result.dir, "posted.json")), false);
  }
  assert.equal(post("No findings.", { env: { T3CODE_THREAD_ID: "reviewer-1\n" } }).status, 2);
});

test("post-local-review.sh takes a one-word body that isn't a path", () => {
  assert.equal(post("N/A").status, 0);
});

test("post-local-review.sh refuses when the reviewing thread is the author's or the merger's, or unknown", () => {
  const cases: [Record<string, string>, string[]][] = [
    [{ T3CODE_THREAD_ID: "author-1" }, []],
    [{ T3CODE_THREAD_ID: "merger-1" }, []],
    [{}, []],
    [{}, ["--thread", "merger-1"]],
    // In a T3 Code thread, --thread can't name another thread.
    [{ T3CODE_THREAD_ID: "merger-1" }, ["--thread", "reviewer-9"]],
  ];
  for (const [env, extra] of cases) {
    const result = post("No findings.", { env, extra });
    assert.equal(result.status, 2, JSON.stringify(env));
    assert.equal(existsSync(join(result.dir, "posted.json")), false);
  }
});

test("post-local-review.sh refuses when the PR's head moved past the SHA it reviewed, or a flag is missing", () => {
  const moved = post("No findings.", { head: other });
  assert.equal(moved.status, 2);
  assert.match(moved.err, /review the new head/);
  assert.equal(existsSync(join(moved.dir, "posted.json")), false);
  const missing = runIn(fixtures(sha, sha), { T3CODE_THREAD_ID: "reviewer-1" }, "post-local-review.sh", "7", bodyFile("ok then"), "--head", sha);
  assert.equal(missing.status, 2);
});

test("post-local-review.sh fails when agent-review.sh reviewed doesn't list the head after posting", () => {
  const result = runIn(fixtures(sha, other), { T3CODE_THREAD_ID: "reviewer-1" }, "post-local-review.sh", "7", bodyFile("No findings."), ...flags);
  assert.notEqual(result.status, 0);
});

test("sweep.sh prs lists PRs idle over an hour with what each waits on, whatever their labels", () => {
  const old = "2020-01-01T00:00:00Z";
  const pr = (number: number, extra: Record<string, unknown> = {}) => ({
    number,
    title: `pr ${number}`,
    updatedAt: old,
    headRefOid: sha,
    isDraft: false,
    labels: { nodes: [] },
    reviewThreads: { nodes: [] },
    ...extra,
  });
  const fixtures: Record<string, unknown> = {};
  // Each PR's comments (for merge-gate.sh held and the CI round markers) and reviews, read whole.
  const answers = (n: number, comments: unknown[] = [], reviews: unknown[] = [], head = sha) => {
    fixtures[`pr ${n}`] = { headRefOid: head, comments: comments.filter((c) => (c as { author?: unknown }).author) };
    fixtures[`repos/adamTrz/agentflows/issues/${n}/comments`] = comments.filter((c) => (c as { user?: unknown }).user);
    fixtures[`repos/adamTrz/agentflows/pulls/${n}/reviews`] = reviews;
  };
  const local = { body: `Local review of ${sha} by review delegate (m), independent of author and merger.`, commit_id: sha };
  const nodes = [
    pr(1),
    pr(2, { reviewThreads: { nodes: [{ isResolved: false }] } }),
    pr(3),
    pr(4),
    pr(5, { updatedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z") }),
    pr(6, { labels: { nodes: [{ name: "autorelease: pending" }] } }),
    pr(7, { isDraft: true }),
    pr(8),
    pr(9, { labels: { nodes: [{ name: "ready-for-human" }] } }),
    pr(10, { labels: { nodes: [{ name: "agent-reviewing" }] } }),
    pr(11),
    pr(12),
  ];
  answers(1);
  answers(2, [], [local]);
  answers(3, [], [local]);
  answers(4, [], [{ body: "Local review of an earlier head", commit_id: "abcdef1234567890abcdef1234567890abcdef12" }]);
  answers(8, [{ author: { login: "adamTrz" }, body: `One-way door: x. Held at ${sha.slice(0, 7)}.` }]);
  answers(9, [{ author: { login: "adamTrz" }, body: "One-way door: x. Held at abcdef1." }]);
  answers(11, [{ user: { login: "github-actions[bot]" }, body: `<!-- agent-review round=1 sha=${sha} -->\nsummary` }]);
  answers(12, [{ user: { login: "adamTrz" }, body: `<!-- agent-review round=1 sha=${sha} --> not the workflow` }]);
  fixtures.graphql = { data: { repository: { pullRequests: { nodes } } } };
  const result = run(fixtures, "sweep.sh", "prs");
  assert.equal(result.status, 0, result.err);
  assert.deepEqual(result.out.split("\n"), [
    `#1 idle since ${old}, waits on local review [] pr 1`,
    `#2 idle since ${old}, waits on open threads [] pr 2`,
    `#3 idle since ${old}, waits on merge [] pr 3`,
    `#4 idle since ${old}, waits on local review [] pr 4`,
    `#9 idle since ${old}, waits on local review [ready-for-human] pr 9`,
    `#11 idle since ${old}, waits on merge [] pr 11`,
    `#12 idle since ${old}, waits on local review [] pr 12`,
  ]);
});

test("sweep.sh prs fails loudly when it can't list the open PRs", () => {
  const result = run({}, "sweep.sh", "prs");
  assert.notEqual(result.status, 0);
  assert.match(result.err, /couldn't list the open PRs/);
});
