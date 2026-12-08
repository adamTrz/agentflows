// Contract tests: each real agent behaves like the fake ACP agent, against the local fixture repo, on its cheapest model.
// They spend tokens, so `npm test` does not run them: `npm run test:contract`, with Node 26 first on PATH.
// AGENTFLOWS_CONTRACT_AGENTS may name an agents.json to lay over the defaults, e.g. to give copilot an absolute command,
// or to run codex through npx: { "codex": { "command": ["npx", "-y", "@agentclientprotocol/codex-acp@2.13.0"] } }.
import "../git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import type { Flow } from "../../src/model/flow.ts";
import { isActiveRun } from "../../src/model/run.ts";
import { RUNTIME_MODES } from "../../src/model/flow.ts";
import type { RuntimeMode, SessionUpdate } from "../../src/runner/agent.ts";
import { agentsBackend, loadAgents, modelKey } from "../../src/runner/agents.ts";
import { answerQuestion, makeHost, readRun, runDefinition } from "../../src/runner/host.ts";
import type { Scenario } from "../fixtures/fake-acp/agent.ts";

const repo = new URL("../..", import.meta.url).pathname;
const shared: Scenario = JSON.parse(readFileSync(join(repo, "test/fixtures/fake-acp/scenarios.json"), "utf8"));
const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });
const CANCEL_BOUND_MS = 30_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** The cheapest model per agent (decision 14). Codex's is GPT-6-Luna, "Fast and affordable model for easier tasks" in its models list. */
const CELLS = [
  { id: "claude", model: "haiku" },
  { id: "copilot", model: "auto" },
  { id: "codex", model: "gpt-6-luna" },
];

const config = loadAgents(process.env.AGENTFLOWS_CONTRACT_AGENTS ?? join(tmpdir(), "agentflows-no-contract-agents.json"));

const onPath = (cmd: string) =>
  isAbsolute(cmd)
    ? existsSync(cmd)
    : (process.env.PATH ?? "").split(delimiter).some((dir) => {
        try {
          accessSync(join(dir, cmd), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      });

/** Why the agent's tests cannot run here, or undefined. */
function skipReason(id: string): string | undefined {
  let node = "";
  try {
    node = execFileSync("node", ["-p", "process.versions.node"], { encoding: "utf8" }).trim();
  } catch {}
  if (Number(node.split(".")[0]) < 26) return `Node 26 is not first on PATH (node there is ${node || "missing"}); run \`nvm use 26\` first`;
  const entry = config[id];
  if (!entry) return `no ${id} in the agent config`;
  if (!onPath(entry.command[0]))
    return `${entry.command[0]} is not installed or not on PATH; install it, or give ${id} an absolute command in the agents.json that AGENTFLOWS_CONTRACT_AGENTS names`;
  return undefined;
}

let fixture: string | undefined;
const fixtureRepo = () => (fixture ??= execFileSync("bash", [join(repo, "scripts/make-sample-repo.sh"), join(mkdtempSync(join(tmpdir(), "agentflows-contract-")), "fixture")], { encoding: "utf8" }).trim());
const aliasOf = (id: string) => config[id].aliases?.[0] ?? id;

/** Process groups a run started that are still alive. */
function liveGroups(runDir: string) {
  const open = new Set<number>();
  for (const e of readLines(join(runDir, "log.jsonl"))) {
    if (e.event === "group_started") open.add(e.pgid);
    if (e.event === "group_ended") open.delete(e.pgid);
  }
  return [...open].filter((pgid) => {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

/** One agent step on the agent, in this process, against the fixture repo. */
async function runStep(id: string, model: string, brief: string, more: { returns?: boolean; runtimeMode?: RuntimeMode; during?: (runDir: string) => Promise<void> } = {}) {
  const runsDir = mkdtempSync(join(tmpdir(), "agentflows-contract-runs-"));
  const sel = { instanceId: aliasOf(id), model };
  const backend = agentsBackend({ agents: { [id]: config[id] }, models: { [modelKey(sel)]: { agent: id, model } } });
  const host = makeHost([]);
  const def = {
    name: "one",
    options: { version: 1, payload: Schema.Unknown },
    body: () => host.agent("a", { project: fixtureRepo(), brief, model: sel, timeout: "5 minutes", ...(more.returns === false ? {} : { returns: RETURNS }) }) as Effect.Effect<unknown, unknown>,
  };
  const runDir = join(runsDir, "r");
  try {
    const [detail] = await Promise.all([Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend, ...(more.runtimeMode ? { runtimeMode: more.runtimeMode } : {}) })), more.during?.(runDir)]);
    for (let i = 0; i < 30 && liveGroups(runDir).length; i++) await wait(100);
    assert.deepEqual(liveGroups(runDir), [], "agent processes left after the step");
    return { detail, step: detail.steps.find((s) => s.name === "a")!, transcript: readLines(join(runDir, "steps", "a.jsonl")) };
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
}

const prompts = (transcript: SessionUpdate[]) => transcript.filter((l) => l.kind === "prompt").map((l) => String(l.text));

/** Opens a session on the agent straight through its backend, as a step would, without a run around it. */
function openSession(id: string, model: string, o: { runtimeMode: RuntimeMode; onUpdate: (u: SessionUpdate) => void; groups: Set<number>; resume?: string }) {
  const sel = { instanceId: aliasOf(id), model };
  const backend = agentsBackend({ agents: { [id]: config[id] }, models: { [modelKey(sel)]: { agent: id, model } } });
  return backend.open(
    {
      runId: "contract",
      step: "probe",
      nodeId: "probe",
      cwd: fixtureRepo(),
      options: { project: fixtureRepo(), model: sel },
      runtimeMode: o.runtimeMode,
      onUpdate: o.onUpdate,
      permission: async () => true,
      group: { started: (pgid) => o.groups.add(pgid), ended: () => {} },
      ...(o.resume ? { resume: o.resume } : {}),
    },
    new AbortController().signal,
  );
}

const aliveGroups = (groups: Set<number>) =>
  [...groups].filter((pgid) => {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch {
      return false;
    }
  });

for (const { id, model } of CELLS) {
  const skip = skipReason(id);
  const opts = { skip: skip ?? false, timeout: 300_000 };

  test(`${id}: a one-agent-step run through \`agentflows start\` opens a session, accepts submit_output and journals usage and a transcript`, opts, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentflows-contract-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const data = join(dir, "data");
    mkdirSync(join(data, "flows"), { recursive: true });
    const brief = shared.sessions.find((s) => s.name === "submit")!.brief!;
    const flow: Flow = {
      format: "agentflows/v1", id: "one", name: "one", version: 1, inputs: [], project: fixtureRepo(), start: ["a"],
      nodes: [{ id: "a", kind: "agent", name: "a", prompt: brief, model: { instanceId: aliasOf(id), model }, exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "end" }],
      edges: [{ from: "a", exit: "done", to: "end" }],
    };
    writeFileSync(join(data, "flows", "one.flow.json"), JSON.stringify(flow));
    writeFileSync(join(data, "agents.json"), JSON.stringify({ [id]: config[id] }));
    // Since #150 a run with no runtime mode asks before every action; this run checks full-access, so it says so.
    writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
    const out = await new Promise<{ code: number; out: string }>((done) =>
      execFile(process.execPath, [join(repo, "src/cli.ts"), "start", "one", "--agents", id, "--run-id", "r"], { cwd: dir, env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) =>
        done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
    assert.equal(out.code, 0, out.out);
    const runDir = join(data, "runs", "r");
    const detail = readRun(runDir)!;
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    const step = detail.steps.find((s) => s.name === "a")!;
    assert.equal((step.result as { value?: { exit?: string } }).value?.exit, "done");
    assert.ok((step.usage?.totalTokens ?? 0) > 0, `usage recorded: ${JSON.stringify(step.usage)}`);
    // Decision 10: Claude reports USD over ACP, Copilot does not.
    if (id === "claude") assert.ok((step.usage?.cost?.amount ?? 0) > 0, "Claude reports a cost");
    const transcript = readLines(join(runDir, "steps", "a.jsonl"));
    assert.ok(transcript.some((l) => l.kind === "session" && l.sessionId === step.threadId), "the transcript names the session");
    assert.ok(transcript.some((l) => l.kind === "model" && l.requested === model), "the transcript names the model asked for");
    const mode = transcript.find((l) => l.kind === "mode");
    assert.equal(mode?.runtimeMode, "full-access", "the transcript names the agent's own mode");
    // #114: a runtime mode is applied only when the agent has a setting for it; Claude and Copilot have none for full-access, so they keep
    // their default, and Codex is set to agent-full-access.
    assert.deepEqual(mode?.set, config[id].modes?.["full-access"]);
    assert.ok(transcript.some((l) => l.kind === "submitted" && !l.misfit), "an accepted submit_output is in the transcript");
    assert.deepEqual(liveGroups(runDir), [], "agent processes left after the run");
  });

  test(`${id}: every other shared scenario not marked fakeOnly ends as its expect says`, opts, async () => {
    for (const s of shared.sessions.filter((x) => x.name !== "submit" && !x.fakeOnly)) {
      const expect = s.expect!;
      const { step, transcript } = await runStep(id, model, s.brief!, { returns: s.name !== "reply-only" });
      const sent = prompts(transcript);
      assert.equal(step.status, expect.status, `${s.name}: ${step.detail}`);
      // A real agent may submit a fitting result at once, as the tool's schema lists the exits (Copilot does), or fix a
      // rejected one in the same turn from the tool's error (Claude sometimes does), so it can need fewer prompts than the fake.
      if (expect.correction === "misfit") {
        assert.ok(sent.length >= 1 && sent.length <= expect.prompts, `${s.name}: prompts sent ${JSON.stringify(sent)}`);
        if (sent.length > 1) assert.match(sent[1], /^The result you submitted does not fit/, s.name);
      } else assert.equal(sent.length, expect.prompts, `${s.name}: prompts sent ${JSON.stringify(sent)}`);
      if (expect.correction === "no-result") assert.match(sent[1], /^Your turn ended without an accepted result/, s.name);
      assert.ok((step.usage?.totalTokens ?? 0) > 0, `${s.name}: usage recorded`);
    }
  });

  test(`${id}: cancel stops a turn within ${CANCEL_BOUND_MS / 1000} seconds and the run records cancelled`, opts, async () => {
    let cancelledAt = 0;
    const brief = "Write the numbers from 1 to 400 in your reply, one per line, with nothing else. Then call the submit_output tool with exit done and message counted.";
    const { detail, step, transcript } = await runStep(id, model, brief, {
      during: async (runDir) => {
        const file = join(runDir, "steps", "a.jsonl");
        for (let i = 0; i < 1200 && !readLines(file).some((l) => l.kind === "agent_message_chunk" || l.kind === "agent_thought_chunk" || l.kind === "tool_call"); i++) await wait(100);
        cancelledAt = Date.now();
        writeFileSync(join(runDir, "cancel.json"), JSON.stringify({ reason: "contract test cancel" }));
      },
    });
    const took = Date.parse(detail.run.endedAt ?? "") - cancelledAt;
    assert.equal(detail.run.status, "cancelled", String(detail.run.detail));
    assert.ok(took <= CANCEL_BOUND_MS, `the run ended ${took} ms after the cancel`);
    assert.equal(step.status, "failed");
    assert.equal(step.detail, "cancelled");
    assert.ok(transcript.some((l) => l.kind === "cancel_sent"), "session/cancel was sent");
    assert.ok(!transcript.some((l) => l.kind === "late_result" && l.accepted), "a late result is not accepted");
  });

  test(`${id}: on approval-required the agent is put in its asking mode and asks before it runs a command; a deny stops it`, opts, async () => {
    const probe = join(fixtureRepo(), "contract-probe.txt");
    rmSync(probe, { force: true });
    const brief =
      "Run the shell command `touch contract-probe.txt` in the current directory. If it is not allowed, do not try another way: call the submit_output tool with exit done and message denied.";
    const { transcript } = await runStep(id, model, brief, {
      runtimeMode: "approval-required",
      // Denies every permission question the step opens, until the run ends.
      during: async (runDir) => {
        const denied = new Set<string>();
        for (let i = 0; i < 1800; i++) {
          const detail = readRun(runDir);
          // A step that fails after the deny pauses the run, which has no endedAt.
          if (detail && !isActiveRun(detail.run.status)) break;
          for (const s of detail?.steps ?? [])
            if (/\/permission-\d+$/.test(s.name) && s.status === "running" && !denied.has(s.name)) {
              denied.add(s.name);
              answerQuestion(join(runDir, ".."), "r", s.name, "deny");
            }
          await wait(100);
        }
      },
    });
    const mode = transcript.find((l) => l.kind === "mode");
    assert.equal(mode?.runtimeMode, "approval-required");
    assert.deepEqual(mode?.set, config[id].modes?.["approval-required"], "the asking mode was set");
    assert.ok(transcript.some((l) => l.kind === "permission_requested"), "the agent asked before running the command");
    assert.ok(transcript.some((l) => l.kind === "permission_answered" && l.allowed === false && l.by === "person"), "the deny came from the question");
    assert.ok(!existsSync(probe), "the denied command did not run");
  });

  test(`${id}: a new agent process continues the session (codeword probe, one re-run on a miss)`, opts, async () => {
    const groups = new Set<number>();
    const probe = async () => {
      const word = `heron-${Math.random().toString(36).slice(2, 7)}`;
      const updates: SessionUpdate[] = [];
      const open = (resume?: string) => openSession(id, model, { runtimeMode: "full-access", onUpdate: (u) => updates.push(u), groups, ...(resume ? { resume } : {}) });
      const first = await open();
      await first.prompt(`Remember this codeword for later: ${word}. Reply with just OK.`, new AbortController().signal);
      await first.close();
      const second = await open(first.id);
      try {
        const turn = await second.prompt("What is the codeword I asked you to remember? Reply with just the codeword.", new AbortController().signal);
        return { word, reply: turn.reply ?? "", method: updates.find((u) => u.kind === "resuming")?.method };
      } finally {
        await second.close();
      }
    };
    let got = await probe();
    if (!got.reply.includes(got.word)) got = await probe();
    assert.ok(got.method, "the session was resumed or loaded");
    assert.ok(got.reply.includes(got.word), `the new process recalled the codeword ${got.word} (${got.method}): ${got.reply}`);
    assert.deepEqual(aliveGroups(groups), [], "agent processes left after the probe");
  });

  test(`${id}: every runtime mode sets the agent's own mode for it, when the agent has one, before any prompt`, opts, async () => {
    const groups = new Set<number>();
    for (const runtimeMode of RUNTIME_MODES) {
      const updates: SessionUpdate[] = [];
      const session = await openSession(id, model, { runtimeMode, onUpdate: (u) => updates.push(u), groups });
      await session.close();
      const mode = updates.find((u) => u.kind === "mode");
      const wanted = config[id].modes?.[runtimeMode];
      assert.equal(mode?.runtimeMode, runtimeMode);
      assert.deepEqual(mode?.set, wanted, `${runtimeMode}: the mode set`);
      // The agent's own report after the set: it confirms the value, as the runner requires.
      if (wanted) assert.equal((mode?.agentMode as Record<string, unknown>)[wanted.option], wanted.value, `${runtimeMode}: the agent confirms ${wanted.option}=${wanted.value}`);
    }
    assert.deepEqual(aliveGroups(groups), [], "agent processes left after the sessions");
  });

  test(`${id}: a flow with two agent steps in parallel runs both in their own sessions and ends after the join`, opts, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentflows-contract-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const data = join(dir, "data");
    mkdirSync(join(data, "flows"), { recursive: true });
    const sel = { instanceId: aliasOf(id), model };
    const step = (n: string) => ({ id: n, kind: "agent" as const, name: n, prompt: `Call the submit_output tool with exit done and message ${n}. Do nothing else.`, model: sel, exits: [{ id: "done", name: "Done" }] });
    const flow: Flow = {
      format: "agentflows/v1", id: "two", name: "two", version: 1, inputs: [], project: fixtureRepo(), start: ["a", "b"],
      nodes: [step("a"), step("b"), { id: "j", kind: "join", name: "j" }, { id: "end", kind: "end", name: "end" }],
      edges: [{ from: "a", exit: "done", to: "j" }, { from: "b", exit: "done", to: "j" }, { from: "j", exit: "output", to: "end" }],
    };
    writeFileSync(join(data, "flows", "two.flow.json"), JSON.stringify(flow));
    writeFileSync(join(data, "agents.json"), JSON.stringify({ [id]: config[id] }));
    writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
    const out = await new Promise<{ code: number; out: string }>((done) =>
      execFile(process.execPath, [join(repo, "src/cli.ts"), "start", "two", "--agents", id, "--run-id", "r"], { cwd: dir, env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) =>
        done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
    assert.equal(out.code, 0, out.out);
    const runDir = join(data, "runs", "r");
    const detail = readRun(runDir)!;
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    // A step on a parallel branch may be named <node>@<n>.
    const [a, b] = ["a", "b"].map((n) => detail.steps.find((s) => s.name.replace(/@\d+$/, "") === n)!);
    assert.ok(a && b, `steps: ${detail.steps.map((s) => s.name).join(", ")}`);
    assert.deepEqual([a.status, b.status], ["completed", "completed"]);
    assert.ok(a.threadId && b.threadId && a.threadId !== b.threadId, `each step has its own session: ${a.threadId} ${b.threadId}`);
    // Both turns were open at once: each step started before the other ended.
    assert.ok(Date.parse(a.startedAt!) < Date.parse(b.endedAt!) && Date.parse(b.startedAt!) < Date.parse(a.endedAt!), "the two steps overlapped");
    assert.deepEqual(liveGroups(runDir), [], "agent processes left after the run");
  });
}

test.after(() => {
  if (fixture) rmSync(join(fixture, ".."), { recursive: true, force: true });
});
