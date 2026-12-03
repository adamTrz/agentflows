import "./git-isolation.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect, Schema } from "effect";
import { compileFlow, loadLibrary, workflowName } from "../src/compiler/compile.ts";
import { acpBackend } from "../src/runner/acp.ts";
import { makeHost, runDefinition } from "../src/runner/host.ts";
import { peer } from "../src/runner/jsonrpc.ts";
import { prepareRun, runRunner } from "../src/runner/runner.ts";
import type { Scenario, SessionScript } from "./fixtures/fake-acp/agent.ts";

const root = new URL("..", import.meta.url).pathname;
const FAKE = join(root, "test/fixtures/fake-acp/agent.ts");
const SUBMIT_MCP = join(root, "src/runner/submit-mcp.ts");
const shared: Scenario = JSON.parse(readFileSync(join(root, "test/fixtures/fake-acp/scenarios.json"), "utf8"));
const RETURNS = Schema.Struct({ exit: Schema.Literals(["done"]), message: Schema.String });

const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A fake ACP backend following `sessions`, with a prompt log in a temp folder. */
function fakeAgent(sessions: SessionScript[]) {
  const dir = mkdtempSync(join(tmpdir(), "t3f-acp-"));
  const log = join(dir, "prompts.jsonl");
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ log, sessions } satisfies Scenario));
  return { backend: acpBackend({ id: "fake-acp", command: [process.execPath, FAKE, file] }), prompts: () => readLines(log), dir };
}

const scenario = (name: string) => {
  const s = shared.sessions.find((x) => x.name === name);
  if (!s) throw new Error(`no shared scenario ${name}`);
  return s;
};

async function runOneStep(name: string, options: Record<string, unknown> = {}) {
  const agent = fakeAgent([scenario(name)]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const def = {
    name: "one",
    options: { version: 1, payload: Schema.Unknown },
    body: () => host.agent("a", { project: agent.dir, brief: "Do it.", returns: RETURNS, ...options }) as Effect.Effect<unknown, unknown>,
  };
  const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend: agent.backend }));
  const step = detail.steps.find((s) => s.name === "a")!;
  return { detail, step, transcript: readLines(join(runsDir, "r", "steps", "a.jsonl")), prompts: agent.prompts(), runsDir };
}

test("submit_output's input schema is the step's result schema, so the exits are an enum; a misfit is recorded and reported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-mcp-"));
  writeFileSync(join(dir, "schema.json"), JSON.stringify(Schema.toJsonSchemaDocument(RETURNS).schema));
  const child = spawn(process.execPath, [SUBMIT_MCP, join(dir, "schema.json"), join(dir, "results.jsonl")], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    const mcp = peer(child.stdout, child.stdin);
    const init = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.equal(init.protocolVersion, "2025-06-18");
    const { tools } = await mcp.request("tools/list");
    assert.deepEqual(tools.map((t: { name: string }) => t.name), ["submit_output"]);
    assert.deepEqual(tools[0].inputSchema.properties.exit.enum, ["done"]);
    const bad = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "finished", message: "x" } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /exit must be one of "done"/);
    const missing = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done" } });
    assert.match(missing.content[0].text, /message is required/);
    const good = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done", message: "ok" } });
    assert.equal(good.isError, false);
    await assert.rejects(mcp.request("resources/list"), /method not found/);
    assert.deepEqual(readLines(join(dir, "results.jsonl")), [
      { output: { exit: "finished", message: "x" }, misfit: 'exit must be one of "done"' },
      { output: { exit: "done" }, misfit: "message is required" },
      { output: { exit: "done", message: "ok" } },
    ]);
  } finally {
    child.kill();
  }
});

test("a step on the fake ACP agent: the submitted result completes it, and usage and the transcript are journaled", async () => {
  const { detail, step, transcript, prompts, runsDir } = await runOneStep("submit");
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual(step.result, { value: { exit: "done", message: "ok" }, thread: step.threadId });
  assert.match(String(step.threadId), /^fake-/);
  assert.deepEqual(step.usage, { inputTokens: 10, outputTokens: 120, cachedReadTokens: 2000, cachedWriteTokens: 300, totalTokens: 2430, cost: { amount: 0.012, currency: "USD" } });
  assert.deepEqual(detail.steps.find((s) => s.name === "a")!.usage, step.usage);
  assert.ok(readLines(join(runsDir, "r", "log.jsonl")).some((e) => e.event === "step_usage" && e.step === "a"));
  const kinds = transcript.map((l) => l.kind);
  assert.deepEqual(kinds, ["agent", "session", "prompt", "agent_message_chunk", "tool_call", "tool_call_update", "usage_update", "submitted"]);
  assert.equal(transcript[0].info.name, "fake-acp");
  assert.equal(transcript[3].content.text, "Did the work.");
  assert.deepEqual(prompts.map((p) => p.text), ["Do it."]);
});

test("a bad submit_output then a correction is accepted through the runner's correction loop", async () => {
  const { step, transcript, prompts } = await runOneStep("bad-submit-then-correction");
  assert.equal(step.status, "completed", String(step.detail));
  assert.deepEqual((step.result as { value: unknown }).value, { exit: "done", message: "ok" });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].text, /^The result you submitted does not fit: [\s\S]*"exit"/);
  assert.match(transcript.find((l) => l.kind === "tool_call_update").content[0].content.text, /Not accepted: exit must be one of "done"/);
  assert.deepEqual(transcript.filter((l) => l.kind === "submitted").map((l) => !!l.misfit), [true, false]);
  assert.deepEqual(step.usage, { inputTokens: 15, outputTokens: 120, totalTokens: 135, cost: { amount: 0.013, currency: "USD" } });
});

test("a turn that ends with no submit gets the no-result correction; three rejected results fail the step and pause the run", async () => {
  const late = await runOneStep("no-submit-then-correction");
  assert.equal(late.step.status, "completed", String(late.step.detail));
  assert.match(late.prompts[1].text, /^Your turn ended without an accepted result/);
  assert.equal(late.step.usage?.totalTokens, 85);
  assert.equal(late.step.usage?.cost, undefined);

  const bad = await runOneStep("always-rejected");
  assert.equal(bad.step.status, "failed");
  assert.equal(bad.detail.run.status, "paused");
  assert.match(String(bad.step.detail), /the agent's result did not fit/);
  assert.equal(bad.prompts.length, 3);
  assert.equal(bad.step.usage?.totalTokens, 6);
});

test("without returns the reply text is the result and the agent gets no MCP server", async () => {
  const { step, transcript } = await runOneStep("reply-only", { returns: undefined });
  assert.equal(step.status, "completed", String(step.detail));
  assert.equal((step.result as { value: unknown }).value, "Just text.");
  assert.equal(transcript.filter((l) => l.kind === "submitted").length, 0);
});

test("an agent that cannot start fails the step with the reason", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  const host = makeHost([]);
  const backend = acpBackend({ id: "broken", command: [process.execPath, "-e", "process.stderr.write('no login'); process.exit(3)"] });
  const def = { name: "one", options: { version: 1, payload: Schema.Unknown }, body: () => host.agent("a", { project: runsDir, brief: "x", returns: RETURNS }) as Effect.Effect<unknown, unknown> };
  const detail = await Effect.runPromise(runDefinition(def, {}, { runId: "r", runsDir, backend }));
  assert.equal(detail.run.status, "paused");
  assert.match(String(detail.steps[0].detail), /the agent exited \(code 3\): no login/);
});

test("two-axis-review runs on the fake ACP agent: every agent step journals usage and a transcript", async () => {
  const library = loadLibrary(join(root, "flows"));
  const step = (name: string, match: string, exit: string, extra: Partial<SessionScript> = {}): SessionScript => ({
    name,
    match,
    turns: [{ say: `${name} here.`, submit: [{ exit, message: `${name} result` }], usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, cost: 0.001 }],
    ...extra,
  });
  const agent = fakeAgent([
    step("check-standards", "claims from the Standards reviewer", "done"),
    step("check-spec", "claims from the Spec reviewer", "done"),
    step("verify-findings", "merged two-axis review", "clean"),
    step("report", "Write the two-axis review report", "done", {
      turns: [
        { submit: [{ exit: "finished", message: "x" }], usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, cost: 0.001 },
        { submit: [{ exit: "done", message: "report result" }], usage: { inputTokens: 50, outputTokens: 5, totalTokens: 55 }, cost: 0.002 },
      ],
    }),
    step("standards", "Standards axis", "done"),
    step("spec", "Spec axis", "done"),
  ]);
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-acp-runs-"));
  prepareRun(runsDir, "r1", () => compileFlow("two-axis-review", library, "runner"), workflowName("two-axis-review"), { project: agent.dir, ticket: "TICKET-1" });
  const detail = await runRunner(runsDir, "r1", agent.backend);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal((detail.run.result as { ending: string }).ending, "clean");
  const agents = detail.steps.filter((s) => s.kind === "agent");
  assert.deepEqual(agents.map((s) => s.name).sort(), ["check-spec@1", "check-standards@0", "report", "spec@1", "standards@0", "verify-findings"]);
  for (const s of agents) {
    assert.equal(s.status, "completed", `${s.name}: ${s.detail}`);
    assert.ok(s.usage && s.usage.totalTokens > 0, s.name);
    const transcript = readLines(join(runsDir, "r1", "steps", `${s.name}.jsonl`));
    assert.ok(transcript.some((l) => l.kind === "session" && l.sessionId === s.threadId), s.name);
    assert.ok(transcript.some((l) => l.kind === "agent_message_chunk" || l.kind === "submitted"), s.name);
  }
  const report = agents.find((s) => s.name === "report")!;
  assert.deepEqual(report.usage, { inputTokens: 150, outputTokens: 15, totalTokens: 165, cost: { amount: 0.002, currency: "USD" } });
  assert.equal(agent.prompts().filter((p) => p.sessionId === report.threadId).length, 2);
});
