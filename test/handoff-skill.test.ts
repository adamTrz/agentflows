// The "Hand off to a flow" skill (#396): the start command it teaches, run as written through a shell against a sim run,
// passes the brief on stdin untouched (never in an argument) and records the origin Claude Code's session id gives.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome, type Home } from "../src/home.ts";
import { ORIGIN_APPS } from "../src/model/run.ts";
import { readRun } from "../src/runner/host.ts";
import { readStart } from "../src/runner/runner.ts";
import { hashesOf, trustNeeded, trustProject } from "../src/trust.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = join(import.meta.dirname, "..");
const skill = readFileSync(join(repo, "skills", "hand-off-to-a-flow", "SKILL.md"), "utf8");

/** The step 5 command block, and the --origin the skill gives for Claude Code. */
const startBlock = skill.match(/```sh\n(agentflows start [^\n]*\n[\s\S]*?)```/)?.[1] ?? "";
const claudeOrigin = skill.match(/Claude Code: `(--origin [^`]+)`/)?.[1] ?? "";

/** A trusted project with one flow, `think`, whose sim script answers its one agent step at once. */
function setup() {
  const home: Home = openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));
  const project = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  mkdirSync(join(project, ".agentflows", "flows"), { recursive: true });
  mkdirSync(join(project, ".agentflows", "sims"), { recursive: true });
  const think = {
    format: "agentflows/v1",
    id: "think",
    name: "Think",
    version: 1,
    project: "/tmp",
    inputs: [{ id: "note", default: "" }],
    start: ["t"],
    nodes: [
      { id: "t", kind: "agent", name: "Think", prompt: "Think it over.", exits: [{ id: "done", name: "Done" }] },
      { id: "end", kind: "end", name: "Thought" },
    ],
    edges: [{ from: "t", exit: "done", to: "end" }],
  };
  writeFileSync(join(project, ".agentflows", "flows", "think.flow.json"), JSON.stringify(think));
  writeFileSync(join(project, ".agentflows", "sims", "think.sim.json"), JSON.stringify({ agents: { t: [{ exit: "done", message: "Thought it over.", delayMs: 0 }] } }));
  trustProject(home, project, hashesOf(trustNeeded(home, project, loadLibrary(flowLayers(home, project)), "think")!));
  return { home, project };
}

async function finished(home: Home, runId: string) {
  for (const until = Date.now() + 10_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    const run = readRun(join(home.runsDir, runId))?.run;
    if (run?.endedAt) return run;
  }
  assert.fail(`run ${runId} never ended`);
}

/** A brief a shell would change, if it read it: variables, a command substitution, quotes and backticks. */
const BRIEF = [
  "## Goal",
  "Ship $HOME's `fix` and $(echo pwned); don't \"quote\" it.",
  "## Done so far",
  "None",
  "## Decisions made",
  "None",
  "## Files and links",
  "None",
  "## Open questions",
  "None",
].join("\n");

/** An input value a shell would change, single-quoted as the skill says, with its ' written as '\\''. */
const NOTE = "it's $HOME; $(echo pwned)";
const NOTE_QUOTED = `'note=${NOTE.replaceAll("'", "'\\''")}'`;

/** The skill's command with its placeholders filled in, `sim` for `start`, run through sh. */
function runSkillCommand(home: Home, project: string, runId: string, sessionId: string | undefined) {
  const cli = `${JSON.stringify(process.execPath)} ${JSON.stringify(join(repo, "src", "cli.ts"))}`;
  const script = startBlock
    .replace("agentflows start <flow> --input '<id>=<value>' ...", `${cli} sim think --input ${NOTE_QUOTED} --run-id ${runId} --root ${JSON.stringify(home.dir)} --project ${JSON.stringify(project)}`)
    .replace("--origin <origin>", claudeOrigin)
    .replace("<the brief, exactly as the person approved it>", BRIEF);
  const env: NodeJS.ProcessEnv = { ...process.env, AGENTFLOWS_HOME: home.dir };
  delete env.CLAUDE_CODE_SESSION_ID;
  if (sessionId !== undefined) env.CLAUDE_CODE_SESSION_ID = sessionId;
  return new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile("sh", ["-c", script], { env }, (err, out, errOut) => done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out, err: errOut }));
  });
}

test("the skill's start command sends the brief on stdin, never in an argument, after a template of the five sections", () => {
  assert.ok(startBlock && claudeOrigin, "the skill has a start command block and a Claude Code origin");
  assert.match(startBlock, /^agentflows start .* --brief - --detach .*<<'AGENTFLOWS_BRIEF'\n.*\nAGENTFLOWS_BRIEF\n$/);
  for (const m of skill.matchAll(/--brief(\s+\S+)?/g)) assert.equal(m[1]?.trim().replace(/`$/, ""), "-", `every --brief in the skill reads stdin: ${m[0]}`);
  const template = skill.match(/```markdown\n([\s\S]*?)```/)?.[1];
  assert.equal(template, "## Goal\n## Done so far\n## Decisions made\n## Files and links\n## Open questions\n");
  for (const m of skill.matchAll(/--origin "?([a-z-]+)/g)) assert.ok((ORIGIN_APPS as readonly string[]).includes(m[1]), m[1]);
});

test("run as the skill writes it, the command starts a detached run with the brief verbatim and Claude Code's session id", async () => {
  const { home, project } = setup();
  const runId = "skill-with-session";
  const got = await runSkillCommand(home, project, runId, "0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6");
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(got.out.trim().split("\n"), [runId, `http://127.0.0.1:4747/#/run/${runId}`]);
  assert.equal((await finished(home, runId)).status, "completed");
  const start = readStart(home.runsDir, runId);
  assert.equal(start.brief, BRIEF);
  assert.deepEqual(start.origin, { app: "claude-code", sessionId: "0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6" });
  assert.equal((start.payload as Record<string, string>).note, NOTE);
});

test("without a Claude Code session id, the skill's origin records the app alone", async () => {
  const { home, project } = setup();
  const runId = "skill-without-session";
  const got = await runSkillCommand(home, project, runId, undefined);
  assert.equal(got.code, 0, got.err);
  await finished(home, runId);
  assert.deepEqual(readStart(home.runsDir, runId).origin, { app: "claude-code" });
});

test("the skill says a request to run or start the flow is not the yes: it always proposes and waits (#396)", () => {
  const step4 = skill.match(/### 4\. Propose it and wait\n([\s\S]*?)\n### 5\./)?.[1] ?? "";
  assert.match(step4, /stop and wait for their reply/);
  assert.match(step4, /The request that brought you here is never that yes, even when it says "run", "start"/);
  assert.match(step4, /Always show the proposal and wait/);
});
