import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { factsJson, oneLine, readFacts, renderFacts } from "../src/facts-cli.ts";
import { duration, money, tokens } from "../src/runs/facts-format.ts";

const repo = new URL("..", import.meta.url).pathname;
// Sim runs recorded by test/fixtures/run-facts/record.ts, and sim save's run with a subflow run.
const root = join(repo, "test", "fixtures", "run-facts");
const runs = join(root, "runs");
const subflowRoot = join(repo, "test", "fixtures", "sim-save");
const withSubflow = join(subflowRoot, "runs");

const facts = (args: string[], env: NodeJS.ProcessEnv = process.env) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "facts", ...args], { env }, (e, stdout, stderr) => done({ code: e ? Number(e.code ?? 1) : 0, out: stdout, err: stderr })),
  );

test("agentflows facts prints a short summary: the ending, the time, then only the facts that say something, each with its step", async () => {
  const { code, out } = await facts(["finished", "--root", root]);
  assert.equal(code, 0);
  const lines = out.trimEnd().split("\n");
  assert.equal(lines[0], "finished (flow-facts): ended at shipped");
  assert.match(lines[1], /^ {2}time: \d+ ms in all; agents \d+ ms, waiting on a person \d+ ms$/);
  assert.deepEqual(lines.slice(2), [
    "  loops: draft ran 2 times, review ran 2 times",
    "  failed attempt: build: the agent's turn was cut short: refusal",
    "  correction prompts: draft#2, 1",
    "  rejected: review answered reject: It misses the empty-string case.",
  ]);
  assert.match((await facts(["failed", "--root", root])).out, /^failed \(flow-facts\): failed in build \(paused\): timed out after 30 minutes\n/);
  assert.match((await facts(["cancelled", "--root", root])).out, /^cancelled \(flow-facts\): cancelled in review: cancelled from the terminal\n/);
});

test("agentflows facts --json prints every fact, versioned, with the subflow runs' facts after the run's", async () => {
  const { code, out } = await facts(["run-loop", "--json", "--root", subflowRoot]);
  assert.equal(code, 0);
  const json = JSON.parse(out);
  assert.equal(json.version, 1);
  assert.deepEqual(json.run.ending, { kind: "end", node: "shipped" });
  assert.deepEqual(json.run.visits.find((v: { node: string }) => v.node === "draft"), { node: "draft", count: 2, steps: ["draft", "draft#2"] });
  assert.deepEqual(json.subflows.map((f: { runId: string }) => f.runId), ["run-loop.sub"]);
  assert.match(renderFacts(readFacts(withSubflow, "run-loop")), /\nsubflow run-loop\.sub \(flow-check\): ended at pass\n/);
});

// The --json shape is public (docs/guide/reference.md, "The facts JSON"). finished.facts.json is written out by hand
// from what the command printed, not rewritten by a script: a change to it is a change to that contract. Renaming or
// removing a field, or giving it a new meaning, bumps "version"; a new field doesn't.
test("agentflows facts --json prints the documented shape: the finished run's facts, field for field", async () => {
  const { code, out } = await facts(["finished", "--json", "--root", root]);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), JSON.parse(readFileSync(join(root, "finished.facts.json"), "utf8")));
});

test("agentflows facts --json prints each other ending's documented shape: failed, cancelled and open", async () => {
  const ending = async (run: string) => JSON.parse((await facts([run, "--json", "--root", root])).out).run.ending;
  assert.deepEqual(await ending("failed"), { kind: "failed", status: "paused", step: "build", error: "timed out after 30 minutes" });
  assert.deepEqual(await ending("cancelled"), { kind: "cancelled", step: "review", reason: "cancelled from the terminal" });
  const report = readFacts(runs, "cancelled");
  report.run.ending = { kind: "open", status: "waiting" };
  assert.deepEqual(factsJson(report).run.ending, { kind: "open", status: "waiting" });
});

test("the --json shape of what a sim run doesn't have: tokens, a cost, a permission question and a model", () => {
  const report = readFacts(runs, "finished");
  const build = report.run.steps.find((s) => s.step === "build")!;
  build.tokens = { input: 300, output: 30, total: 3300, cost: { amount: 1.5, currency: "USD" } };
  build.permissions = [{ step: "build/attempt-2/permission-1", tool: "execute", allowed: false, by: "person", waitedMs: 20 }];
  build.models = [
    {
      step: "build/attempt-2",
      agent: "claude",
      requested: "opus",
      reported: "claude-opus-5-5",
      substitution: { from: "opus", to: "sonnet" },
      options: [{ id: "effort", value: "high", from: "reasoning" }],
      dropped: [{ id: "thinking", value: "on", why: "the agent offers no thinking option" }],
    },
  ];
  // A field the facts carry that the JSON doesn't name stays out.
  Object.assign(report.run, { extra: true });
  const json = factsJson(report);
  const step = json.run.steps.find((s) => s.step === "build")!;
  assert.deepEqual(
    { tokens: step.tokens, permissions: step.permissions, models: step.models },
    {
      tokens: { input: 300, output: 30, total: 3300, cost: { amount: 1.5, currency: "USD" } },
      permissions: [{ step: "build/attempt-2/permission-1", tool: "execute", allowed: false, by: "person", waitedMs: 20 }],
      models: [
        {
          step: "build/attempt-2",
          agent: "claude",
          requested: "opus",
          reported: "claude-opus-5-5",
          substitution: { from: "opus", to: "sonnet" },
          options: [{ id: "effort", value: "high" }],
          dropped: [{ id: "thinking", value: "on", why: "the agent offers no thinking option" }],
        },
      ],
    },
  );
  assert.equal("extra" in json.run, false);
  assert.deepEqual(Object.keys(json), ["version", "run", "subflows"]);
});

test("agentflows facts says what's wrong with a run it can't read, and reads nothing outside the runs folder", async () => {
  const missing = await facts(["nope", "--root", root]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /^No runner run nope in .*a T3 run keeps its record in T3\. Pass the --root serve uses/);
  const climb = await facts(["../run-facts", "--root", root]);
  assert.equal(climb.code, 1);
  assert.match(climb.err, /^"\.\.\/run-facts" is not a run id\.$/m);
  assert.match((await facts(["--root", root])).err, /^Which run\? agentflows facts <run> \[--json\]$/m);
  assert.match((await facts(["finished", "--runs", runs])).err, /^agentflows facts reads the runs folder of a data folder: pass --root <folder>, not --runs\.$/m);
  // Reads only: a mistyped data folder isn't created.
  const typo = join(mkdtempSync(join(tmpdir(), "flows-facts-")), "agentflow");
  assert.equal((await facts(["finished", "--root", typo])).code, 1);
  assert.equal(existsSync(typo), false);
});

test("the plain form names each permission question's step, the tool asked for, who answered it and how long a person took", () => {
  const report = readFacts(runs, "finished");
  report.run.permissions = [
    { step: "build/attempt-2/permission-1", tool: "execute", allowed: false, by: "person", waitedMs: 95_000 },
    { step: "build/attempt-2", tool: "read", allowed: true, by: "auto", waitedMs: null },
    { step: "build/attempt-2", tool: null, allowed: true, by: "agentflows", waitedMs: null },
    { step: "build/attempt-2/permission-2", tool: null, allowed: null, by: null, waitedMs: null },
  ];
  assert.match(
    renderFacts(report),
    /\n {2}permission: build\/attempt-2\/permission-1 execute, denied by person after 1 min 35 s\n {2}permission: build\/attempt-2 read, allowed by auto\n {2}permission: build\/attempt-2, allowed by agentflows\n {2}permission: build\/attempt-2\/permission-2, unanswered$/,
  );
});

test("the plain form keeps each fact on one line: an agent's or a person's text loses its newlines and escape codes, and long text is cut", () => {
  const report = readFacts(runs, "finished");
  report.run.rejects = [{ step: "review", choice: "reject", reason: "Two things:\n- tests\n\u001b[31mred\u001b[0m" }];
  report.run.failedAttempts = [{ step: "build", attempt: 1, error: "x".repeat(400) }];
  const lines = renderFacts(report).split("\n");
  assert.ok(lines.includes("  rejected: review answered reject: Two things: - tests red"));
  assert.ok(lines.includes(`  failed attempt: build: ${"x".repeat(300 - "failed attempt: build: ".length - 3)}...`));
  assert.equal(oneLine("a\tb\r\nc\u0000d"), "a b c d");
  // Whole escape sequences go, not only their ESC byte: colours, cursor moves, a C1 CSI, an OSC link and title.
  assert.equal(oneLine("\u001b[1;31mred\u001b[0m \u001b[2K\u001b[10;5Hmoved \u009b31mc1\u009b0m"), "red moved c1");
  assert.equal(oneLine("\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007 \u001b]0;title\u001b\\done"), "link done");
  assert.equal(oneLine("x\u001bcy"), "xy");
});

test("a subflow run whose record names a run above it is read once, not forever", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-facts-"));
  cpSync(withSubflow, dir, { recursive: true });
  // A hand-edited run.json: the folder run-loop.sub says it is run run-loop, so its own children would be itself again.
  const file = join(dir, "run-loop.sub", "run.json");
  const d = JSON.parse(readFileSync(file, "utf8"));
  d.run.runId = "run-loop";
  writeFileSync(file, JSON.stringify(d));
  assert.deepEqual(readFacts(dir, "run-loop").subflows.map((f) => f.runId), ["run-loop"]);
});

test("durations read in the largest units that matter", () => {
  assert.deepEqual([duration(850), duration(1500), duration(59_960), duration(95_000), duration(120_000), duration(4_000_000), duration(7_200_000)], ["850 ms", "1.5 s", "1 min", "1 min 35 s", "2 min", "1 h 6 min", "2 h"]);
  assert.deepEqual([tokens(950), tokens(1234), tokens(100_001), tokens(950_000), tokens(999_960), tokens(2_500_000)], ["950", "1.2k", "100k", "950k", "1M", "2.5M"]);
  assert.deepEqual([money(0), money(0.004), money(0.0123), money(0.999), money(1e-7), money(1.5), money(1234.4)], ["0", "0.004", "0.012", "0.99", "0.0000001", "1.50", "1234"]);
});

test("agentflows facts scrubs what it prints, in both forms: a secret environment value, the project folder, its repo link and other paths", async () => {
  // Fake values only. A copy of the failed sim run whose project is a git repo, failing with all of them in its error.
  const dataRoot = mkdtempSync(join(tmpdir(), "flows-facts-"));
  const project = join(dataRoot, "Secret Project");
  mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/acme/secret-repo.git"]);
  cpSync(join(runs, "failed"), join(dataRoot, "runs", "failed"), { recursive: true });
  const file = join(dataRoot, "runs", "failed", "run.json");
  const d = JSON.parse(readFileSync(file, "utf8"));
  const secret = "plain-fake-value-0123";
  d.run.input = { project };
  d.run.detail = `Cause([Fail(Error: push from ${project} with ${secret} and sk-ant-api03-FAKEfakeFAKEfakeFAKE0123 to https://github.com/acme/secret-repo/pull/3 failed in /opt/some one/x/y)])`;
  writeFileSync(file, JSON.stringify(d));
  const env = { ...process.env, FAKE_API_TOKEN: secret };
  const error = "push from <project> with <token> and <token> to <project> failed in <path>";
  const json = await facts(["failed", "--json", "--root", dataRoot], env);
  assert.equal(JSON.parse(json.out).run.ending.error, error);
  const plain = await facts(["failed", "--root", dataRoot], env);
  assert.equal(plain.out.split("\n")[0], `failed (flow-facts): failed in build (paused): ${error}`);
  for (const out of [json.out, plain.out]) assert.doesNotMatch(out, /Secret Project|plain-fake|sk-ant|secret-repo|some one/);
});
