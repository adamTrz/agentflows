import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RUNTIME_MODES, type AgentNode, type Flow } from "../src/model/flow.ts";
import { loadSubstitutions, mapOptions, parseTarget, substitutionsFile } from "../src/runner/substitutions.ts";
import { CLAUDE_ACP, CODEX_ACP, DEFAULT_AGENTS, agentOf, commandProblem, checkModels, checkRunner as checkRunnerIn, detectAgents, limitAgents, loadAgents, resolveModels } from "../src/runner/agents.ts";
import { alive, readRun } from "../src/runner/host.ts";
import { FAKE_MODES, type Scenario, type SessionScript } from "./fixtures/fake-acp/agent.ts";
import { isAllowed } from "../src/runner/agent-env.ts";

const repo = new URL("..", import.meta.url).pathname;
const FAKE = join(repo, "test/fixtures/fake-acp/agent.ts");
const shared: Scenario = JSON.parse(readFileSync(join(repo, "test/fixtures/fake-acp/scenarios.json"), "utf8"));
const SUBMIT = shared.sessions.find((s) => s.name === "submit")!;
const readLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const oneStep = (project: string, brief: string, model = { instanceId: "fakeInstance", model: "m2" }): Flow => ({
  format: "agentflows/v1", id: "one", name: "one", version: 1, inputs: [], project, start: ["a"],
  nodes: [{ id: "a", kind: "agent", name: "a", prompt: brief, model, exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "end" }],
  edges: [{ from: "a", exit: "done", to: "end" }],
});

/** Runner readiness of one flow, alone or with the subflows it runs. */
const checkRunner = (
  flow: Flow,
  config: Parameters<typeof checkRunnerIn>[2],
  detected: Parameters<typeof checkRunnerIn>[3],
  mode?: Parameters<typeof checkRunnerIn>[4],
  pick = {},
  more: Flow[] = [],
  subs?: Parameters<typeof checkRunnerIn>[6],
) => checkRunnerIn(flow.id, new Map([flow, ...more].map((f) => [f.id, f])), config, detected, mode, pick, subs);

/** A data folder with the one-step flow, and a fake agent in agents.json following `sessions`. */
function setup(sessions: SessionScript[], more: Partial<Scenario> = {}, entry: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flows-agents-"));
  const data = join(dir, "data");
  const project = join(dir, "project");
  mkdirSync(join(data, "flows"), { recursive: true });
  mkdirSync(project);
  const log = join(dir, "log.jsonl");
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ log, models: ["m1", "m2"], sessions, ...more } satisfies Scenario));
  writeFileSync(join(data, "flows", "one.flow.json"), JSON.stringify(oneStep(project, sessions[0].brief ?? "Do it.")));
  const agents = (e: Record<string, unknown>) => writeFileSync(join(data, "agents.json"), JSON.stringify({ fake: { command: [process.execPath, FAKE, scenario], aliases: ["fakeInstance"], ...e } }));
  agents(entry);
  // The fake agent has no asking mode, so these runs opt out of the approval-required default (#127); the tests that set a mode write their own.
  writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
  const runDir = join(data, "runs", "r");
  return { dir, data, log, agents, runDir, lines: () => readLines(log), pids: () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : [])) };
}

// HOME is a folder under the data folder, so `check --runner` reads skills from there, never from the real home.
const cli = (args: string[], data: string, cwd: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], { cwd, env: { ...process.env, AGENTFLOWS_HOME: data, T3CODE_HOME: join(data, "t3"), HOME: join(data, "home") } }, (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
  );

async function noneLeft(pids: number[]) {
  for (let i = 0; i < 20 && pids.some(alive); i++) await wait(100);
  assert.deepEqual(pids.filter(alive), [], "agent processes left behind");
}

test("agents.json lays its entries over the defaults per id, and a broken entry names the file and agent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-agents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "agents.json");
  assert.deepEqual(loadAgents(file), DEFAULT_AGENTS);
  assert.deepEqual([DEFAULT_AGENTS.claude.command, DEFAULT_AGENTS.claude.aliases], [["claude-agent-acp"], ["claudeAgent"]]);
  assert.deepEqual(DEFAULT_AGENTS.copilot.command, ["copilot", "--acp"]);
  assert.deepEqual(DEFAULT_AGENTS.copilot.aliases, ["acpRegistry_github_copilot"]);
  writeFileSync(file, JSON.stringify({ copilot: { command: ["/opt/copilot", "--acp"] }, other: { command: ["other-acp"] } }));
  const config = loadAgents(file);
  assert.deepEqual(config.copilot, { ...DEFAULT_AGENTS.copilot, command: ["/opt/copilot", "--acp"] });
  assert.deepEqual(config.other, { command: ["other-acp"] });
  assert.equal(agentOf(config, "acpRegistry_github_copilot"), "copilot");
  assert.equal(agentOf(config, "claude"), "claude");
  assert.equal(agentOf(config, "codex"), "codex");
  assert.equal(agentOf(config, "nobody"), undefined);
  writeFileSync(file, JSON.stringify({ bad: { command: [] } }));
  assert.throws(() => loadAgents(file), /agents\.json: agent "bad": needs a command/);
  writeFileSync(file, JSON.stringify({ copilot: { modelArg: true } }));
  assert.throws(() => loadAgents(file), /agent "copilot": modelArg must be a flag/);
  writeFileSync(file, JSON.stringify({ claude: { env: null } }));
  assert.throws(() => loadAgents(file), /agent "claude": env must map names to strings/);
  writeFileSync(file, JSON.stringify({ claude: { modes: { "approval-required": { option: "mode" } } } }));
  assert.throws(() => loadAgents(file), /agent "claude": modes must map runtime modes/);
  assert.deepEqual(DEFAULT_AGENTS.claude.modes, { "approval-required": { option: "mode", value: "default" } });
  assert.deepEqual(DEFAULT_AGENTS.copilot.modes, { "approval-required": { option: "allow_all", value: "off" } });
  writeFileSync(file, JSON.stringify({ claude: null }));
  assert.throws(() => loadAgents(file), /agent "claude" must be an object/);
  assert.throws(() => limitAgents(DEFAULT_AGENTS, ["constructor"]), /no agent constructor/);
  assert.throws(() => limitAgents(DEFAULT_AGENTS, ["claude", "gemini"]), /no agent gemini in the agent config; it has claude, copilot, codex/);
  assert.deepEqual(Object.keys(limitAgents(DEFAULT_AGENTS, ["copilot"])), ["copilot"]);
});

test("codex runs codex-acp with our MCP server kept, and sets a Codex mode for every runtime mode (#115)", () => {
  const codex = DEFAULT_AGENTS.codex;
  assert.deepEqual(codex.command, ["codex-acp"]);
  // T3's Codex instance id is "codex", the entry's own id, so it needs no alias.
  assert.equal(codex.aliases, undefined);
  assert.equal(agentOf(DEFAULT_AGENTS, "codex"), "codex");
  assert.deepEqual(codex.env, { DISABLE_MCP_CONFIG_FILTERING: "true" });
  assert.deepEqual(codex.modes, {
    "full-access": { option: "mode", value: "agent-full-access" },
    auto: { option: "mode", value: "agent" },
    "auto-accept-edits": { option: "mode", value: "workspace-write" },
    "approval-required": { option: "mode", value: "read-only" },
  });
  assert.equal(CODEX_ACP.install, "npm install -g @agentclientprotocol/codex-acp@2.13.0");
  const dir = mkdtempSync(join(tmpdir(), "flows-codex-"));
  try {
    assert.equal(
      commandProblem("codex", { ...codex, env: { ...codex.env, PATH: dir } }),
      `codex-acp is not on PATH; install the Codex ACP adapter, pinned to version ${CODEX_ACP.version}:  ${CODEX_ACP.install}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each step's model resolves through ids and aliases, --agent puts every step on one agent, and an agent left out stops the start", () => {
  const flow = (sel: Flow["model"]) => new Map([["one", { ...oneStep("/p", "x"), model: sel, nodes: [{ id: "a", kind: "agent", name: "a", prompt: "x", exits: [] }, { id: "b", kind: "agent", name: "b", prompt: "y", exits: [], model: { instanceId: "acpRegistry_github_copilot", model: "gpt" } }] } as Flow]]);
  const lib = flow({ instanceId: "claudeAgent", model: "opus" });
  assert.deepEqual(resolveModels("one", lib, DEFAULT_AGENTS, {}), { "claudeAgent/opus": { agent: "claude", model: "opus" }, "acpRegistry_github_copilot/gpt": { agent: "copilot", model: "gpt" } });
  assert.deepEqual(resolveModels("one", lib, DEFAULT_AGENTS, { agent: "claude", model: "haiku" }), { "claudeAgent/opus": { agent: "claude", model: "haiku" }, "acpRegistry_github_copilot/gpt": { agent: "claude", model: "haiku" } });
  assert.throws(
    () => resolveModels("one", lib, limitAgents(DEFAULT_AGENTS, ["claude"]), {}),
    /a step uses "acpRegistry_github_copilot\/gpt", and no agent in the config \(claude\) answers to "acpRegistry_github_copilot"; map it in substitutions\.json, for example {2}\{ "acpRegistry_github_copilot\/gpt": "claude" \}, or pick one with --agent/,
  );
  assert.throws(() => resolveModels("one", lib, DEFAULT_AGENTS, { model: "haiku" }), /--model needs --agent/);
  assert.throws(() => resolveModels("one", lib, limitAgents(DEFAULT_AGENTS, ["claude"]), { agent: "copilot" }), /--agent copilot is not in the agent config \(claude\)/);
  // --agent alone keeps the model of a step that already names that agent, and puts every other step on its default (#528).
  assert.deepEqual(resolveModels("one", lib, DEFAULT_AGENTS, { agent: "copilot" }), { "claudeAgent/opus": { agent: "copilot" }, "acpRegistry_github_copilot/gpt": { agent: "copilot", model: "gpt" } });
  // "Names that agent" reads the picked agent's own id and aliases, as the backend does, even when an alias is another agent's id.
  const aliasing = { ...DEFAULT_AGENTS, foo: { command: ["foo"], aliases: ["claudeAgent"] } };
  assert.deepEqual(resolveModels("one", lib, aliasing, { agent: "foo" }), { "claudeAgent/opus": { agent: "foo", model: "opus" }, "acpRegistry_github_copilot/gpt": { agent: "foo" } });
  assert.deepEqual(resolveModels("one", flow(undefined), DEFAULT_AGENTS, { agent: "copilot" }), { default: { agent: "copilot" }, "acpRegistry_github_copilot/gpt": { agent: "copilot", model: "gpt" } });
  // A node continuing another opens a session on the flow's model only when it runs first, so that model resolves where an agent answers to it, and never stops the start.
  const continuing = (sel: Flow["model"]) =>
    new Map([["one", { ...oneStep("/p", "x"), model: sel, nodes: [{ id: "a", kind: "agent", name: "a", prompt: "x", exits: [], model: { instanceId: "claudeAgent", model: "opus" } }, { id: "b", kind: "agent", name: "b", prompt: "y", exits: [], continueThreadOf: "a" }] } as Flow]]);
  assert.deepEqual(resolveModels("one", continuing({ instanceId: "acpRegistry_github_copilot", model: "gpt" }), DEFAULT_AGENTS, {}), { "claudeAgent/opus": { agent: "claude", model: "opus" }, "acpRegistry_github_copilot/gpt": { agent: "copilot", model: "gpt" } });
  assert.deepEqual(resolveModels("one", continuing({ instanceId: "nobody", model: "x" }), DEFAULT_AGENTS, {}), { "claudeAgent/opus": { agent: "claude", model: "opus" } });
});

test("start runs a one-agent-step flow on the agent its model names, sets the model, and journals usage and a transcript", async () => {
  const s = setup([SUBMIT]);
  try {
    const out = await cli(["start", "one", "--agents", "fake", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^a: completed, 2430 tokens, 0\.012 USD$/m);
    const start = JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8"));
    assert.equal(start.engine, "runner");
    assert.deepEqual(Object.keys(start.agents), ["fake"]);
    assert.deepEqual(start.models, { "fakeInstance/m2": { agent: "fake", model: "m2" } });
    const detail = readRun(s.runDir)!;
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    const step = detail.steps.find((x) => x.name === "a")!;
    assert.equal(step.usage?.totalTokens, 2430);
    assert.equal(step.usage?.cost?.amount, 0.012);
    // Once in the check before the run, once in the step.
    assert.deepEqual(s.lines().filter((l) => "model" in l), [{ model: "m2" }, { model: "m2" }]);
    assert.equal(s.lines().filter((l) => "text" in l).length, 1, "the check before the run sends no prompt");
    assert.equal(statSync(join(s.runDir, "start.json")).mode & 0o777, 0o600, "start.json holds the agents' env, so only its owner reads it");
    const transcript = readLines(join(s.runDir, "steps", "a.jsonl"));
    assert.ok(transcript.some((l) => l.kind === "session" && l.sessionId === step.threadId));
    assert.ok(transcript.some((l) => l.kind === "model" && l.agent === "fake" && l.requested === "m2" && l.reported === "m2" && l.via === "session model option"));
    assert.ok(transcript.some((l) => l.kind === "mode" && l.runtimeMode === "full-access" && l.agentMode.mode === "auto" && !l.set), "full-access leaves the agent's own mode as it starts");
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("--agent with --model puts the step on that agent, through its modelArg, journaled as requested; a model the agent does not offer stops the start", async () => {
  const s = setup([SUBMIT], {}, { modelArg: "--model" });
  const misfit = /checking fake before the run: fake does not offer model cheap; it offers m1, m2\. A run keeps the models it started with, so start a new run, for example with --agent fake --model m1; the run was not started/;
  try {
    const out = await cli(["start", "one", "--agent", "fake", "--model", "m2", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.equal(JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8")).agent, "fake");
    // The check before the run opens the agent without the flag and reads the models it lists (#528); only the step passes the flag.
    assert.deepEqual(s.lines().filter((l) => "args" in l), [{ args: ["--model", "m2"] }]);
    assert.equal(readRun(s.runDir)!.run.status, "completed");
    const model = readLines(join(s.runDir, "steps", "a.jsonl")).find((l) => l.kind === "model");
    // The fake reports its own current model, so the mismatch shows; an agent that reports none reads "not reported by the agent".
    assert.deepEqual([model.requested, model.via, model.reported], ["m2", "command flag --model", "m1"]);
    // A command-flag model the agent's model option does not list stops the start, as a session-option model does (#528).
    const flagged = await cli(["start", "one", "--agent", "fake", "--model", "cheap", "--run-id", "r1"], s.data, s.dir);
    assert.equal(flagged.code, 1);
    assert.match(flagged.out, misfit);
    assert.ok(!existsSync(join(s.data, "runs", "r1")), "no run folder");
    s.agents({});
    const missing = await cli(["start", "one", "--agent", "fake", "--model", "cheap", "--run-id", "r2"], s.data, s.dir);
    assert.equal(missing.code, 1);
    assert.match(missing.out, misfit);
    assert.ok(!existsSync(join(s.data, "runs", "r2")), "no run folder");
    assert.equal(s.lines().filter((l) => "text" in l).length, 1, "only the first run prompted");
    assert.match((await cli(["start", "one", "--run-id", "r"], s.data, s.dir)).out, /run r already exists; resume it with {2}agentflows run r/);
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("--agents limits the agent config: a step whose agent is left out stops the start before a run folder is made", async () => {
  const s = setup([SUBMIT]);
  try {
    const out = await cli(["start", "one", "--agents", "claude", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 1);
    assert.match(out.out, /^  fakeInstance\/m2 \(a\): no agent in the agent config \(claude\) answers to "fakeInstance"\nTo run them, map it in \S+substitutions\.json, for example {2}\{ "fakeInstance\/m2": "claude" \}\.\nOr run every step on one agent with --agent <id>\. Nothing ran\.$/m);
    assert.ok(!existsSync(s.runDir));
    assert.match((await cli(["start", "one", "--agents", "fake,gemini"], s.data, s.dir)).out, /no agent gemini in the agent config/);
    assert.match((await cli(["start", "one", "--agents", ""], s.data, s.dir)).out, /--agents needs at least one agent id/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("substitutions map a step's flow model to another agent and model, --agent wins over them, and a mapping to an agent left out stops the start", () => {
  const lib = new Map([["one", { ...oneStep("/p", "x"), nodes: [{ id: "a", kind: "agent", name: "a", prompt: "x", exits: [], model: { instanceId: "acpRegistry_github_copilot", model: "gpt" } }, { id: "b", kind: "agent", name: "b", prompt: "y", exits: [], model: { instanceId: "claudeAgent", model: "claude-opus-5-5" } }] } as Flow]]);
  const claudeOnly = limitAgents(DEFAULT_AGENTS, ["claude"]);
  const subs = { file: "/data/substitutions.json", map: { "acpRegistry_github_copilot/gpt": { agent: "claude", model: "opus" }, "claudeAgent/claude-opus-5-5": { agent: "claude" } } };
  assert.deepEqual(resolveModels("one", lib, claudeOnly, {}, subs), {
    "acpRegistry_github_copilot/gpt": { agent: "claude", model: "opus", by: "substitution" },
    "claudeAgent/claude-opus-5-5": { agent: "claude", by: "substitution" },
  });
  assert.deepEqual(resolveModels("one", lib, claudeOnly, { agent: "claude", model: "haiku" }, subs)["acpRegistry_github_copilot/gpt"], { agent: "claude", model: "haiku" });
  // A node continuing another resolves its own model best-effort, through the store too.
  const continuing = new Map([["one", { ...lib.get("one")!, nodes: [...lib.get("one")!.nodes, { id: "c", kind: "agent", name: "c", prompt: "z", exits: [], continueThreadOf: "a", model: { instanceId: "acpRegistry_github_copilot", model: "other" } }] } as Flow]]);
  const withOther = { ...subs, map: { ...subs.map, "acpRegistry_github_copilot/other": { agent: "claude", model: "haiku" } } };
  assert.deepEqual(resolveModels("one", continuing, claudeOnly, {}, withOther)["acpRegistry_github_copilot/other"], { agent: "claude", model: "haiku", by: "substitution" });
  assert.equal(resolveModels("one", continuing, claudeOnly, {}, subs)["acpRegistry_github_copilot/other"], undefined);
  assert.throws(
    () => resolveModels("one", lib, claudeOnly, {}, { ...subs, map: { ...subs.map, "acpRegistry_github_copilot/gpt": { agent: "copilot" } } }),
    /\/data\/substitutions\.json maps "acpRegistry_github_copilot\/gpt" to copilot, but the agent config has no copilot \(it has claude\)/,
  );
});

test("the substitution store is a hand-editable map of flow models to agent and model, and a broken entry names the file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-subs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = substitutionsFile(dir);
  assert.deepEqual(loadSubstitutions(file), {});
  writeFileSync(file, JSON.stringify({ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus", "claudeAgent/claude-opus-5-5": "claude", "x/y": "a/b/c" }));
  assert.deepEqual(loadSubstitutions(file), { "acpRegistry_github_copilot/gpt-6.1-terra": { agent: "claude", model: "opus" }, "claudeAgent/claude-opus-5-5": { agent: "claude" }, "x/y": { agent: "a", model: "b/c" } });
  writeFileSync(file, JSON.stringify({ copilot: "claude" }));
  assert.throws(() => loadSubstitutions(file), /substitutions\.json: "copilot" must be a flow's <instanceId>\/<model>/);
  writeFileSync(file, JSON.stringify({ "a/b": 3 }));
  assert.throws(() => loadSubstitutions(file), /substitutions\.json: "a\/b" must map to "<agent>" or "<agent>\/<model>"/);
  writeFileSync(file, "[");
  assert.throws(() => loadSubstitutions(file), /substitutions\.json: /);
});

test("options map by meaning onto the session's: effort and reasoning_effort are one, and one the target lacks is dropped with the reason", () => {
  const offered = [{ id: "effort", values: ["low", "high"] }, { id: "mode", values: ["auto"] }];
  assert.deepEqual(mapOptions([{ id: "reasoning_effort", value: "high" }, { id: "thinking", value: true }], offered, "claude"), {
    set: [{ id: "effort", value: "high", from: "reasoning_effort" }],
    dropped: [{ id: "thinking", value: "true", why: "claude offers no thinking option" }],
  });
  assert.deepEqual(mapOptions([{ id: "effort", value: "max" }], offered, "claude").dropped, [{ id: "effort", value: "max", why: "claude offers effort low, high, not max" }]);
  assert.deepEqual(mapOptions([{ id: "effort", value: "low" }], [{ id: "reasoning_effort", values: ["low"] }], "copilot").set, [{ id: "reasoning_effort", value: "low", from: "effort" }]);
  assert.deepEqual(mapOptions(undefined, offered, "claude"), { set: [], dropped: [] });
  // Both names in one flow set the option once; the runner's own options and an option with no listed values are never set.
  assert.deepEqual(mapOptions([{ id: "effort", value: "low" }, { id: "reasoning_effort", value: "high" }], offered, "claude"), {
    set: [{ id: "effort", value: "low" }],
    dropped: [{ id: "reasoning_effort", value: "high", why: "effort is already set to low from effort" }],
  });
  assert.deepEqual(mapOptions([{ id: "mode", value: "auto" }], offered, "claude", new Set(["mode"])).dropped, [{ id: "mode", value: "auto", why: "the runner sets mode itself, so a flow option cannot" }]);
  assert.deepEqual(mapOptions([{ id: "thinking", value: true }], [{ id: "thinking", values: [] }], "claude").dropped, [
    { id: "thinking", value: "true", why: "claude's thinking lists no values to choose from, so true cannot be set" },
  ]);
});

test("two-axis-review runs with the agent config limited to claude: each agent step journals its substitution, dropped options and the model that ran", async () => {
  const flow = shared.flows!["two-axis-review"];
  const dir = mkdtempSync(join(tmpdir(), "flows-subs-"));
  const data = join(dir, "data");
  const project = join(dir, "project");
  mkdirSync(join(data, "flows"), { recursive: true });
  mkdirSync(project);
  for (const args of [["init", "-q"], ["commit", "-q", "--allow-empty", "-m", "base"]]) execFileSync("git", args, { cwd: project });
  const log = join(dir, "log.jsonl");
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ log, models: ["default", "opus", "haiku"], sessions: flow.sessions } satisfies Scenario));
  writeFileSync(join(data, "agents.json"), JSON.stringify({ claude: { command: [process.execPath, FAKE, scenario] } }));
  // The fake offers neither default asking mode, so this check opts out of approval-required (#127).
  writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
  const pids = () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : []));
  const input = Object.entries({ project, ...flow.input }).flatMap(([k, v]) => ["--input", `${k}=${v}`]);
  try {
    const unmapped = await cli(["check", "two-axis-review", "--runner", "--agents", "claude"], data, dir);
    assert.equal(unmapped.code, 0, unmapped.out);
    assert.match(unmapped.out, /warning runner needs_substitution at model: No agent in the agent config \(claude\) answers to "acpRegistry_github_copilot", so the run needs a substitution: map it in \S+substitutions\.json, for example {2}\{ "acpRegistry_github_copilot\/gpt-6\.1-terra": "claude\/opus" \}/);
    assert.match(unmapped.out, /warning runner needs_substitution at nodes\[2\]\.model: claude does not offer model "claude-opus-5-5" \(it offers default, opus, haiku\), so the run needs a substitution: map it in \S+, for example {2}\{ "claudeAgent\/claude-opus-5-5": "claude\/opus" \}/);
    const refused = await cli(["start", "two-axis-review", "--agents", "claude", "--run-id", "r0", ...input], data, dir);
    assert.equal(refused.code, 1);
    assert.match(refused.out, /acpRegistry_github_copilot\/gpt-6\.1-terra \(Standards review, Spec review\): no agent in the agent config \(claude\) answers to "acpRegistry_github_copilot"\nTo run them, map it in/);
    assert.ok(!existsSync(join(data, "runs", "r0")));

    writeFileSync(substitutionsFile(data), JSON.stringify({ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus", "claudeAgent/claude-opus-5-5": "claude/opus", "claudeAgent/claude-opsu-5-5": "claude" }));
    const mapped = await cli(["check", "two-axis-review", "--runner", "--agents", "claude"], data, dir);
    assert.equal(mapped.code, 0, mapped.out);
    assert.match(mapped.out, /warning runner substitution_unused: "claudeAgent\/claude-opsu-5-5" in \S+substitutions\.json matches no step of any flow here; check it for a typo\./);
    assert.doesNotMatch(mapped.out, /needs_substitution/);
    assert.match(mapped.out, /warning runner substituted at model: Runs on claude\/opus instead of "acpRegistry_github_copilot\/gpt-6\.1-terra", as \S+substitutions\.json maps it\./);

    const out = await cli(["start", "two-axis-review", "--agents", "claude", "--run-id", "r", ...input], data, dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^substituted: acpRegistry_github_copilot\/gpt-6\.1-terra -> claude\/opus \(\S+substitutions\.json\)$/m);
    assert.match(out.out, /^substituted: claudeAgent\/claude-opus-5-5 -> claude\/opus \(\S+substitutions\.json\)$/m);
    const runDir = join(data, "runs", "r");
    assert.deepEqual(JSON.parse(readFileSync(join(runDir, "start.json"), "utf8")).models, {
      "acpRegistry_github_copilot/gpt-6.1-terra": { agent: "claude", model: "opus", by: "substitution" },
      "claudeAgent/claude-opus-5-5": { agent: "claude", model: "opus", by: "substitution" },
    });
    const detail = readRun(runDir)!;
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.equal((detail.run.result as { ending: string }).ending, flow.ending);
    const steps = detail.steps.filter((x) => x.kind === "agent");
    assert.deepEqual(steps.map((x) => x.name.replace(/@\d+$/, "")).sort(), flow.sessions.map((x) => x.name).sort());
    const journal = readLines(join(runDir, "log.jsonl"));
    for (const step of steps) {
      const copilot = ["standards", "spec"].includes(step.name.replace(/@\d+$/, ""));
      const from = copilot ? "acpRegistry_github_copilot/gpt-6.1-terra" : "claudeAgent/claude-opus-5-5";
      const ran = journal.findLast((e) => e.event === "step_updated" && e.step === step.name && e.set.ran)?.set.ran;
      assert.deepEqual(
        ran,
        {
          agent: "claude",
          requested: "opus",
          via: "session model option",
          reported: "opus",
          substitution: { from, to: "claude/opus" },
          ...(copilot ? { dropped: [{ id: "reasoning_effort", value: "high", why: "claude offers no effort or reasoning_effort option" }] } : {}),
        },
        step.name,
      );
      assert.deepEqual(step.ran, ran, `${step.name} in run.json`);
    }
    await noneLeft(pids());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mapped option is set on the session and journaled, and a step on the agent's default model journals the model it reports", async () => {
  const s = setup([SUBMIT], { options: { effort: ["low", "high"] } });
  try {
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes[0].model.options = [{ id: "reasoning_effort", value: "high" }];
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.deepEqual(s.lines().filter((l) => "effort" in l), [{ effort: "high" }]);
    assert.deepEqual(readRun(s.runDir)!.steps[0].ran, { agent: "fake", requested: "m2", via: "session model option", reported: "m2", options: [{ id: "effort", value: "high", from: "reasoning_effort" }] });
    // --agent naming the step's own agent keeps its model and its effort (#528).
    const plain = await cli(["start", "one", "--agent", "fake", "--run-id", "r2"], s.data, s.dir);
    assert.equal(plain.code, 0, plain.out);
    const ran = readRun(join(s.data, "runs", "r2"))!.steps[0].ran;
    assert.deepEqual(ran, { agent: "fake", requested: "m2", via: "session model option", reported: "m2", options: [{ id: "effort", value: "high", from: "reasoning_effort" }] });
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("--agent alone falls back to the agent's default for a step whose own model it does not offer, through a session option or a modelArg, and says so; --model still stops (#528)", async () => {
  for (const entry of [{}, { modelArg: "--model" }]) {
    const s = setup([SUBMIT], { options: { effort: ["low", "high"] } }, entry);
    try {
      const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
      flow.nodes[0].model.model = "m3";
      flow.nodes[0].model.options = [{ id: "reasoning_effort", value: "high" }];
      writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
      const out = await cli(["start", "one", "--agent", "fake", "--run-id", "r"], s.data, s.dir);
      assert.equal(out.code, 0, out.out);
      assert.match(out.out, /^fell back: fake does not offer model m3 \(it offers m1, m2\), so the steps on "fakeInstance\/m3" run on its default model$/m);
      assert.deepEqual(JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8")).models, { "fakeInstance/m3": { agent: "fake", fallback: "m3" } });
      const ran = readRun(s.runDir)!.steps[0].ran;
      assert.deepEqual([ran?.requested, ran?.via, ran?.fallback], [null, "the agent's default", "m3"]);
      // Its reasoning effort was chosen for m3, so it is dropped with the model, as a moved step's is.
      assert.deepEqual(ran?.dropped, [{ id: "reasoning_effort", value: "high", why: "fake does not offer model m3, so this step runs on its default model" }]);
      assert.deepEqual(s.lines().filter((l) => "effort" in l), [], "the effort never reaches the agent");
      assert.deepEqual(s.lines().filter((l) => "args" in l), [], "no --model reaches the agent");
      // --model replacing the step's own model on its own agent drops the effort chosen for that model too.
      const other = await cli(["start", "one", "--agent", "fake", "--model", "m2", "--run-id", "r3"], s.data, s.dir);
      assert.equal(other.code, 0, other.out);
      const ranOther = readRun(join(s.data, "runs", "r3"))!.steps[0].ran;
      assert.deepEqual([ranOther?.requested, ranOther?.fallback, ranOther?.dropped], [
        "m2",
        undefined,
        [{ id: "reasoning_effort", value: "high", why: "every step runs on model m2, not on m3, which this step's flow names" }],
      ]);
      const picked = await cli(["start", "one", "--agent", "fake", "--model", "m3", "--run-id", "r2"], s.data, s.dir);
      assert.equal(picked.code, 1);
      assert.match(picked.out, /fake does not offer model m3; it offers m1, m2/);
      assert.ok(!existsSync(join(s.data, "runs", "r2")), "no run folder");
      await noneLeft(s.pids());
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
  }
});

test("with no --agent, a model a modelArg agent does not list, a substitution's included, falls back to its default with the note and the field, so the run still starts (#528)", async () => {
  const s = setup([SUBMIT], {}, { modelArg: "--model" });
  try {
    writeFileSync(substitutionsFile(s.data), JSON.stringify({ "fakeInstance/m2": "fake/m9" }));
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^fell back: fake does not offer model m9 \(it offers m1, m2\), so the steps on "fakeInstance\/m2" run on its default model$/m);
    assert.deepEqual(JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8")).models, { "fakeInstance/m2": { agent: "fake", by: "substitution", fallback: "m9" } });
    const ran = readRun(s.runDir)!.steps[0].ran;
    assert.deepEqual([ran?.requested, ran?.fallback], [null, "m9"]);
    assert.deepEqual(s.lines().filter((l) => "args" in l), [], "no --model reaches the agent");
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("--agent moving a step off the agent its flow names runs it on that agent's default and drops its effort, journaled with the reason (#528)", async () => {
  const s = setup([SUBMIT], { options: { effort: ["low", "high"], verbosity: ["terse", "full"] } });
  try {
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes[0].model.options = [{ id: "reasoning_effort", value: "high" }, { id: "verbosity", value: "full" }];
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const fake = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8")).fake;
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ fake, other: { ...fake, aliases: ["otherInstance"] } }));
    const out = await cli(["start", "one", "--agent", "other", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.deepEqual(JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8")).models, { "fakeInstance/m2": { agent: "other" } });
    assert.deepEqual(s.lines().filter((l) => "effort" in l), [], "the effort never reaches the other agent");
    assert.deepEqual(readRun(s.runDir)!.steps[0].ran, {
      agent: "other",
      requested: null,
      via: "the agent's default",
      reported: "m1",
      options: [{ id: "verbosity", value: "full" }],
      dropped: [{ id: "reasoning_effort", value: "high", why: "every step runs on other, not on the agent this step's flow names" }],
    });
    // Only the flow's reasoning effort is dropped: an option the flow names by an agent's own spelling, effort, is no reasoning effort it set, so it maps as before.
    flow.nodes[0].model.options = [{ id: "effort", value: "low" }];
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const own = await cli(["start", "one", "--agent", "other", "--run-id", "r2"], s.data, s.dir);
    assert.equal(own.code, 0, own.out);
    assert.deepEqual(s.lines().filter((l) => "effort" in l), [{ effort: "low" }]);
    const ran = readRun(join(s.data, "runs", "r2"))!.steps[0].ran;
    assert.deepEqual([ran?.options, ran?.dropped], [[{ id: "effort", value: "low" }], undefined]);
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a flow that names only a missing agent gets the substitution warning in check and the same hint at start, naming an agent that can run here", async () => {
  const s = setup([SUBMIT]);
  try {
    const fake = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8")).fake;
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ fake, copilot: { command: [join(s.dir, "no-copilot"), "--acp"] } }));
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes[0].model = { instanceId: "acpRegistry_github_copilot", model: "gpt" };
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const check = await cli(["check", "one", "--runner", "--agents", "fake,copilot"], s.data, s.dir);
    assert.equal(check.code, 0, check.out);
    assert.match(check.out, /warning runner needs_substitution at nodes\[0\]\.model: copilot cannot run here: .*no-copilot does not exist.*, so the run needs a substitution: map it in \S+, for example {2}\{ "acpRegistry_github_copilot\/gpt": "fake\/m1" \}\./);
    const start = await cli(["start", "one", "--agents", "fake,copilot", "--run-id", "r"], s.data, s.dir);
    assert.equal(start.code, 1);
    assert.match(start.out, /acpRegistry_github_copilot\/gpt \(a\): copilot cannot run here: .*no-copilot does not exist.*\nTo run them, map it in \S+substitutions\.json, for example {2}\{ "acpRegistry_github_copilot\/gpt": "fake" \}/);
    // With no other agent that can run here, start gives no example that would fail the same way.
    const alone = await cli(["start", "one", "--agents", "copilot", "--run-id", "r"], s.data, s.dir);
    assert.doesNotMatch(alone.out, /map it in/);
    // A mapping whose model the agent does not offer names the line to fix.
    writeFileSync(substitutionsFile(s.data), JSON.stringify({ "acpRegistry_github_copilot/gpt": "fake/m9" }));
    const wrong = await cli(["start", "one", "--agents", "fake,copilot", "--run-id", "r"], s.data, s.dir);
    assert.match(wrong.out, /acpRegistry_github_copilot\/gpt \(a\): \S+substitutions\.json maps it to fake\/m9, but fake does not offer model m9;.*\nFix "acpRegistry_github_copilot\/gpt" in \S+substitutions\.json\./);
    // A broken store stops a run that needs it, and leaves --agent working.
    writeFileSync(substitutionsFile(s.data), "{");
    assert.match((await cli(["start", "one", "--agents", "fake,copilot", "--run-id", "r"], s.data, s.dir)).out, /substitutions\.json: .*; it holds an object such as/);
    const picked = await cli(["check", "one", "--runner", "--agent", "fake"], s.data, s.dir);
    assert.equal(picked.code, 0, picked.out);
    assert.ok(!existsSync(s.runDir));
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("on approval-required a flow option naming the mode option is dropped, so the step still asks", async () => {
  const s = setup([SUBMIT], {}, { modes: FAKE_MODES });
  try {
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes[0].runtimeMode = "approval-required";
    flow.nodes[0].model.options = [{ id: "mode", value: "auto" }];
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.deepEqual(s.lines().filter((l) => "mode" in l), [{ mode: "ask" }]);
    assert.deepEqual(readRun(s.runDir)!.steps[0].ran?.dropped, [{ id: "mode", value: "auto", why: "the runner sets mode itself, so a flow option cannot" }]);
    const transcript = readLines(join(s.runDir, "steps", "a.jsonl"));
    assert.equal(transcript.find((l) => l.kind === "mode").agentMode.mode, "ask");
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a resumed real-agent run uses the agent start.json records, even after agents.json changes", async () => {
  const brief = "Do the work, then call the submit_output tool with exit done and message ok.";
  const turns: SessionScript["turns"] = [{ hang: true, submit: [{ exit: "done", message: "ok" }], usage: { inputTokens: 5, outputTokens: 20, totalTokens: 25 } }];
  const s = setup([{ name: "resume", brief, turns }], { continues: "resume" });
  writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(s.dir, "scenario.json"), "utf8")), state: join(s.dir, "state.json") }));
  const prompts = () => s.lines().filter((l) => "text" in l);
  const first = spawn(process.execPath, [join(repo, "src", "cli.ts"), "start", "one", "--run-id", "r"], { cwd: s.dir, env: { ...process.env, AGENTFLOWS_HOME: s.data }, stdio: "ignore" });
  try {
    for (let i = 0; i < 200 && !s.lines().some((l) => "hanging" in l); i++) await wait(50);
    assert.equal(prompts().length, 1, "the first runner reached the hanging prompt");
    const runner = JSON.parse(readFileSync(join(s.runDir, "lock"), "utf8")).pid;
    process.kill(runner, "SIGKILL");
    await once(first, "exit");
    // A changed agents.json does not reach a run that has started.
    s.agents({ command: ["/nonexistent/agent"] });
    const out = await cli(["run", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^r completed$/m);
    const after = prompts().slice(1);
    assert.equal(after.length, 1);
    assert.equal(after[0].sessionId, prompts()[0].sessionId);
    assert.match(after[0].text, /^Your session was interrupted/);
    await noneLeft(s.pids());
  } finally {
    first.kill("SIGKILL");
    for (const pid of s.pids()) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    }
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("approval-required puts the agent in its asking mode before the first prompt, and fails closed when it has none", async () => {
  const s = setup([SUBMIT], {}, { modes: FAKE_MODES });
  try {
    writeFileSync(join(s.data, "config.json"), JSON.stringify({ runtimeMode: "approval-required" }));
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    const mode = readLines(join(s.runDir, "steps", "a.jsonl")).find((l) => l.kind === "mode");
    assert.deepEqual([mode.runtimeMode, mode.set, mode.agentMode], ["approval-required", FAKE_MODES["approval-required"], { mode: "ask" }]);
    const log = s.lines();
    assert.ok(log.findIndex((l) => l.mode === "ask") < log.findIndex((l) => "text" in l), "the mode is set before the prompt");

    for (const [entry, more, why] of [
      [{ modes: undefined }, {}, /fake has no asking mode in agents\.json \(modes\["approval-required"\]\), so approval-required cannot be enforced; the step did not start/],
      [{ modes: FAKE_MODES }, { modes: false }, /fake does not offer mode=ask, so approval-required cannot be enforced; the step did not start/],
      // An agent that answers set_config_option without the options, or ignores it and still reports auto.
      [{ modes: FAKE_MODES }, { setConfig: "no-options" }, /fake did not confirm mode=ask \(it reports no options\), so approval-required cannot be enforced; the step did not start/],
      [{ modes: FAKE_MODES }, { setConfig: "ignore" }, /fake did not confirm mode=ask \(it reports mode=auto\), so approval-required cannot be enforced; the step did not start/],
    ] as const) {
      const t = setup([SUBMIT], more, entry);
      try {
        writeFileSync(join(t.data, "config.json"), JSON.stringify({ runtimeMode: "approval-required" }));
        const failed = await cli(["start", "one", "--run-id", "r"], t.data, t.dir);
        assert.equal(failed.code, 1);
        assert.match(failed.out, why);
        assert.equal(t.lines().filter((l) => "text" in l).length, 0, "no prompt reached the agent");
        await noneLeft(t.pids());
      } finally {
        rmSync(t.dir, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("every runtime mode applies the agent's mode for it at session start, and fails closed when the agent does not offer or confirm it (#114)", async () => {
  const FULL = { "full-access": { option: "mode", value: "auto" } };
  const s = setup([SUBMIT], {}, { modes: FULL });
  try {
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    const mode = readLines(join(s.runDir, "steps", "a.jsonl")).find((l) => l.kind === "mode");
    assert.deepEqual([mode.runtimeMode, mode.set, mode.agentMode], ["full-access", FULL["full-access"], { mode: "auto" }]);
    // The log holds the check before the run and the step; only the step sets the mode, before its prompt.
    const log = s.lines();
    assert.equal(log.filter((l) => l.mode === "auto").length, 1, "the check before the run sets no mode");
    assert.ok(log.findIndex((l) => l.mode === "auto") < log.findIndex((l) => "text" in l), "the mode is set before the prompt");
    // A runtime mode the agent has no setting for keeps the agent's default, as Claude and Copilot do outside approval-required.
    const plain = setup([SUBMIT], {}, { modes: FAKE_MODES });
    try {
      assert.equal((await cli(["start", "one", "--run-id", "r"], plain.data, plain.dir)).code, 0);
      assert.deepEqual(plain.lines().filter((l) => "mode" in l), [], "no mode was set");
      assert.equal(readLines(join(plain.runDir, "steps", "a.jsonl")).find((l) => l.kind === "mode").set, undefined);
    } finally {
      rmSync(plain.dir, { recursive: true, force: true });
    }
    for (const [more, why] of [
      [{ modes: false }, /fake does not offer mode=auto, so full-access cannot be enforced; the step did not start/],
      [{ setConfig: "no-options" }, /fake did not confirm mode=auto \(it reports no options\), so full-access cannot be enforced; the step did not start/],
    ] as const) {
      const t = setup([SUBMIT], more, { modes: FULL });
      try {
        const failed = await cli(["start", "one", "--run-id", "r"], t.data, t.dir);
        assert.equal(failed.code, 1);
        assert.match(failed.out, why);
        assert.equal(t.lines().filter((l) => "text" in l).length, 0, "no prompt reached the agent");
        await noneLeft(t.pids());
      } finally {
        rmSync(t.dir, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

// codex-acp 2.13.0's `mode` option (src/AgentMode.ts): `agent` ("Auto review") is its default, so it comes first here as the fake's current value.
const CODEX_ACP_MODES = ["agent", "read-only", "workspace-write", "agent-full-access"];

test("codex's default entry, on a fake offering codex-acp's mode values: every runtime mode sets and confirms its Codex mode before the prompt (#116)", async () => {
  const codex = DEFAULT_AGENTS.codex;
  const s = setup([SUBMIT], { modes: false, options: { mode: CODEX_ACP_MODES } }, { modes: codex.modes, env: codex.env });
  try {
    for (const runtimeMode of RUNTIME_MODES) {
      writeFileSync(join(s.data, "config.json"), JSON.stringify({ runtimeMode }));
      const before = s.lines().length;
      const out = await cli(["start", "one", "--run-id", runtimeMode], s.data, s.dir);
      assert.equal(out.code, 0, `${runtimeMode}: ${out.out}`);
      const wanted = codex.modes![runtimeMode]!;
      const mode = readLines(join(s.data, "runs", runtimeMode, "steps", "a.jsonl")).find((l) => l.kind === "mode");
      assert.deepEqual([mode.runtimeMode, mode.set, mode.agentMode], [runtimeMode, wanted, { mode: wanted.value }], runtimeMode);
      const log = s.lines().slice(before);
      assert.ok(log.findIndex((l) => l.mode === wanted.value) < log.findIndex((l) => "text" in l), `${runtimeMode}: the mode is set before the prompt`);
    }
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("start runs a flow whose step continues another step's session, on the same agent and session (#26)", async () => {
  const s = setup([SUBMIT], { continues: "load" });
  try {
    const scenario = JSON.parse(readFileSync(join(s.dir, "scenario.json"), "utf8"));
    writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ ...scenario, state: join(s.dir, "state.json") }));
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes.splice(1, 0, { id: "b", kind: "agent", name: "b", prompt: "More.", continueThreadOf: "a", exits: [{ id: "done", name: "Done" }] });
    flow.edges = [{ from: "a", exit: "done", to: "b" }, { from: "b", exit: "done", to: "end" }];
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const out = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    const wait = await cli(["wait", "r"], s.data, s.dir);
    const detail = readRun(s.runDir)!;
    assert.equal(detail.run.status, "completed", `${wait.out} ${detail.run.detail}`);
    const [a, b] = ["a", "b"].map((n) => detail.steps.find((x) => x.name === n)!);
    assert.equal(b.threadId, a.threadId);
    const prompts = s.lines().filter((l) => "text" in l);
    assert.deepEqual(prompts.map((l) => l.sessionId), [a.threadId, a.threadId], "b prompted a's session");
    assert.match(prompts[1].text, /More\./);
    assert.equal(s.lines().filter((l) => "pid" in l).length >= 2, true, "b ran in a new agent process");
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("Ctrl-C on start cancels the detached run and waits for it to record cancelled", async () => {
  const turns: SessionScript["turns"] = [{ waitForCancel: true }];
  const s = setup([{ name: "slow", brief: "Take your time.", turns }]);
  const cliProcess = spawn(process.execPath, [join(repo, "src", "cli.ts"), "start", "one", "--run-id", "r"], { cwd: s.dir, env: { ...process.env, AGENTFLOWS_HOME: s.data }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  cliProcess.stdout!.on("data", (d) => (out += d));
  cliProcess.stderr!.on("data", (d) => (out += d));
  try {
    for (let i = 0; i < 200 && !s.lines().some((l) => "text" in l); i++) await wait(50);
    assert.ok(s.lines().some((l) => "text" in l), "the step prompted the agent");
    cliProcess.kill("SIGINT");
    const [code] = await once(cliProcess, "exit");
    assert.equal(code, 1, out);
    assert.match(out, /cancelling r\.\.\./);
    const detail = readRun(s.runDir)!;
    assert.equal(detail.run.status, "cancelled");
    assert.equal(detail.run.detail, "cancelled from the terminal");
    await noneLeft(s.pids());
  } finally {
    cliProcess.kill("SIGKILL");
    rmSync(s.dir, { recursive: true, force: true });
  }
});

/** An agent that starts, logs its pid and never answers: it waits on a timer, it does not spin. */
function silentAgent(dir: string) {
  const pidFile = join(dir, "silent.pid");
  const command = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 60000)`];
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  return { command, pid };
}

test("the check before the run gives up on an agent that does not open a session, and kills it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-agents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const silent = silentAgent(dir);
  await assert.rejects(
    checkModels({ mute: { command: silent.command } }, { "x/m": { agent: "mute", model: "m" } }, undefined, 1500),
    /checking mute before the run: mute did not open a session within 1\.5 seconds; the run was not started/,
  );
  assert.ok(silent.pid() > 0, "the agent started");
  await noneLeft([silent.pid()]);
});

test("the check before the run stops on an agent with a modelArg whose model listing times out or fails, and lets any model through when it lists none (#528)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-agents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const silent = silentAgent(dir);
  await assert.rejects(
    checkModels({ mute: { command: silent.command, modelArg: "--model" } }, { "x/m": { agent: "mute", model: "m" } }, undefined, 1500),
    /checking mute before the run: mute did not open a session within 1\.5 seconds; the run was not started/,
  );
  await noneLeft([silent.pid()]);
  await assert.rejects(checkModels({ dead: { command: [process.execPath, "-e", "process.exit(3)"], modelArg: "--model" } }, { "x/m": { agent: "dead", model: "m" } }, undefined, 5000), (e: Error) => {
    assert.match(e.message, /^checking dead before the run: .+; the run was not started$/s);
    assert.doesNotMatch(e.message, /does not offer model/);
    return true;
  });
  const s = setup([SUBMIT], { models: undefined }, { modelArg: "--model" });
  t.after(() => rmSync(s.dir, { recursive: true, force: true }));
  const out = await cli(["start", "one", "--agent", "fake", "--model", "anything", "--run-id", "r"], s.data, s.dir);
  assert.equal(out.code, 0, out.out);
  assert.deepEqual(s.lines().filter((l) => "args" in l), [{ args: ["--model", "anything"] }], "one session without the flag for the check, then the step with it");
  assert.equal(readRun(s.runDir)!.run.status, "completed");
  await noneLeft(s.pids());
});

test("Ctrl-C during the check before the run closes the agent and starts no run", async () => {
  const s = setup([SUBMIT]);
  const silent = silentAgent(s.dir);
  s.agents({ command: silent.command });
  const cliProcess = spawn(process.execPath, [join(repo, "src", "cli.ts"), "start", "one", "--run-id", "r"], { cwd: s.dir, env: { ...process.env, AGENTFLOWS_HOME: s.data }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  cliProcess.stdout!.on("data", (d) => (out += d));
  cliProcess.stderr!.on("data", (d) => (out += d));
  try {
    for (let i = 0; i < 200 && !silent.pid(); i++) await wait(50);
    assert.ok(silent.pid() > 0, "the check started the agent");
    cliProcess.kill("SIGINT");
    const [code] = await once(cliProcess, "exit");
    assert.equal(code, 1, out);
    assert.match(out, /checking fake before the run: cancelled; the run was not started/);
    assert.ok(!existsSync(s.runDir), "no run folder");
    await noneLeft([silent.pid()]);
  } finally {
    cliProcess.kill("SIGKILL");
    try {
      process.kill(-silent.pid(), "SIGKILL");
    } catch {}
    rmSync(s.dir, { recursive: true, force: true });
  }
});

/** checkRunner with full-access as the default, for checks about models and agents rather than modes (#127). */
const checkFull = (...[flow, config, detected, mode, ...rest]: Parameters<typeof checkRunner>) => checkRunner(flow, config, detected, mode ?? "full-access", ...rest);

test("detection records the models and options an agent offers, and runner readiness flags a model it does not offer", async () => {
  const s = setup([SUBMIT]);
  try {
    const fake = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8")).fake;
    const config = { fake: { ...fake, modes: FAKE_MODES } };
    const detected = await detectAgents(config);
    assert.deepEqual(detected.fake, {
      info: { name: "fake-acp", version: "0" },
      models: ["m1", "m2"],
      options: [{ id: "mode", category: "mode", values: ["auto", "ask"] }, { id: "model", category: "model", values: ["m1", "m2"] }],
    });
    const flow = (model: string) => oneStep(s.dir, "Do it.", { instanceId: "fakeInstance", model });
    assert.deepEqual(checkFull(flow("m2"), config, detected), { errors: [], warnings: [] });
    // A model the agent does not offer is a warning that names the substitution to add (SPEC 6), an error once mapped.
    assert.deepEqual(checkFull(flow("m3"), config, detected), {
      errors: [],
      warnings: [
        {
          code: "needs_substitution",
          path: "nodes[0].model",
          message: `fake does not offer model "m3" (it offers m1, m2), so the run needs a substitution: map it in substitutions.json, for example  { "fakeInstance/m3": "fake/m1" }.`,
        },
      ],
    });
    const subs = (to: Record<string, string>) => ({ file: "s.json", map: Object.fromEntries(Object.entries(to).map(([k, v]) => [k, parseTarget(v)])) });
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, {}, [], subs({ "fakeInstance/m3": "fake/m2" })), {
      errors: [],
      warnings: [{ code: "substituted", path: "nodes[0].model", message: `Runs on fake/m2 instead of "fakeInstance/m3", as s.json maps it.` }],
    });
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, {}, [], subs({ "fakeInstance/m3": "fake/m9" })).errors, [
      { code: "unknown_model", path: "nodes[0].model", message: `fake does not offer model "m9". It offers: m1, m2. Fix "fakeInstance/m3" in s.json.` },
    ]);
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, {}, [], subs({ "fakeInstance/m3": "gone" })).errors.map((i) => i.message), [
      `s.json maps "fakeInstance/m3" to gone, but the agent config (fake) has no gone.`,
    ]);
    // --agent and --model resolve as start does: every step on that agent, with that model.
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, { agent: "fake", model: "m2" }).errors, []);
    // --agent alone keeps the step's own model on that agent (#528); one the agent does not offer falls back to its default, as start does.
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, { agent: "fake" }), {
      errors: [],
      warnings: [{ code: "model_fallback", path: "nodes[0]", message: 'fake does not offer model "m3" (it offers m1, m2), so the step runs on fake\'s default model.' }],
    });
    assert.deepEqual(checkFull(flow("m2"), config, detected, undefined, { agent: "fake" }).errors, []);
    // A command-flag model that the agent does not list falls back too, a substitution's included; only --model's stops.
    const viaFlag = { fake: { ...config.fake, modelArg: "--model" } };
    assert.deepEqual(checkFull(flow("m3"), viaFlag, detected).warnings.map((i) => i.code), ["model_fallback"]);
    assert.deepEqual(checkFull(flow("m3"), viaFlag, detected, undefined, {}, [], subs({ "fakeInstance/m3": "fake/m9" })).warnings.map((i) => i.code), ["substituted", "model_fallback"]);
    assert.deepEqual(checkFull(flow("m3"), viaFlag, detected, undefined, { agent: "fake", model: "m9" }).errors.map((i) => i.code), ["unknown_model"]);
    assert.deepEqual(checkFull(flow("m3"), config, detected, undefined, { agent: "fake", model: "m9" }).errors.map((i) => [i.code, i.path]), [["unknown_model", "nodes[0]"]]);
    assert.throws(() => checkFull(flow("m2"), config, detected, undefined, { model: "m2" }), /--model needs --agent/);
    // A subflow's steps count, as start resolves them. A step that continues another step's session runs on that step's
    // agent, so only the opener counts; a step that continues its own session opens it on its first visit, so it counts.
    const child: Flow = { ...oneStep(s.dir, "Do it.", { instanceId: "nope", model: "m2" }), id: "child", name: "child" };
    const parent: Flow = {
      ...flow("m2"), id: "parent", name: "parent", start: ["sub"],
      nodes: [{ id: "sub", kind: "subflow", name: "sub", flow: "child" }, { id: "end", kind: "end", name: "end" }],
      edges: [{ from: "sub", exit: "done", to: "end" }],
    };
    assert.deepEqual(checkFull(parent, config, detected, undefined, {}, [child]).warnings.map((i) => [i.code, i.path]), [["needs_substitution", "child: nodes[0].model"]]);
    const continued = flow("m2");
    continued.nodes.splice(1, 0, { id: "b", kind: "agent", name: "b", prompt: "More.", continueThreadOf: "a", exits: [{ id: "done", name: "Done" }] });
    continued.edges = [{ from: "a", exit: "done", to: "b" }, { from: "b", exit: "done", to: "end" }];
    assert.deepEqual(checkFull(continued, config, detected), { errors: [], warnings: [] });
    const { model: _, ...a } = flow("m2").nodes[0] as AgentNode;
    const loop: Flow = { ...flow("m2"), model: { instanceId: "fakeInstance", model: "m3" }, nodes: [{ ...a, continueThreadOf: "a" }, flow("m2").nodes[1]] };
    assert.deepEqual(checkFull(loop, config, detected).warnings.map((i) => [i.code, i.path]), [["needs_substitution", "model"]]);
    const other = oneStep(s.dir, "Do it.", { instanceId: "elsewhere", model: "m2" });
    assert.match(checkFull(other, config, detected).warnings[0].message, /^No agent in the agent config \(fake\) answers to "elsewhere", so the run needs a substitution: .*"elsewhere\/m2": "fake\/m1"/);
    // With no agent that can run here, there is nothing to map to.
    assert.deepEqual(checkFull(other, config, { fake: { problem: "gone" } }).errors.map((i) => i.code), ["agent_unknown"]);
    // approval-required, as the per-user default or set on the step, needs the asking mode the agent offers.
    assert.deepEqual(checkFull(flow("m2"), config, detected, "approval-required").errors, []);
    assert.deepEqual(checkFull(flow("m2"), { fake }, detected, "approval-required").errors.map((i) => [i.code, i.path]), [["no_asking_mode", "nodes[0]"]]);
    const asking = { ...flow("m2"), nodes: flow("m2").nodes.map((n) => (n.kind === "agent" ? { ...n, runtimeMode: "approval-required" as const } : n)) };
    const noAsk = { fake: { ...fake, modes: { "approval-required": { option: "mode", value: "never" } } } };
    assert.deepEqual(checkFull(asking, noAsk, detected).errors.map((i) => [i.code, i.path]), [["asking_mode_unoffered", "nodes[0].runtimeMode"]]);
    // Any other runtime mode with a setting needs that setting offered; one with none keeps the agent's default.
    // Detection sets no mode, so an unoffered setting is this error, not an agent that cannot run here.
    const full = { fake: { ...fake, modes: { "full-access": { option: "mode", value: "never" } } } };
    const fullDetected = await detectAgents(full);
    assert.equal(fullDetected.fake.problem, undefined);
    assert.deepEqual(checkFull(flow("m2"), full, fullDetected, "full-access").errors.map((i) => [i.code, i.path, i.message]), [["mode_unoffered", "nodes[0]", "fake does not offer mode=never, so full-access cannot be enforced."]]);
    assert.deepEqual(checkFull(flow("m2"), full, fullDetected, "auto").errors, []);
    // An agent with no model option takes its model as a command flag (Copilot), so the model is not checked.
    s.agents({ modelArg: "--model" });
    writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ log: s.log, sessions: [SUBMIT] }));
    const flagged = { fake: { ...fake, modelArg: "--model" } };
    const plain = await detectAgents(flagged);
    assert.equal(plain.fake.models, undefined);
    assert.deepEqual(checkFull(flow("anything"), flagged, plain), {
      errors: [],
      warnings: [{ code: "model_unlisted", path: "nodes[0].model", message: `fake lists no models over ACP and takes its model through --model, so "anything" was not checked.` }],
    });
    assert.deepEqual(checkFull(flow("anything"), { fake }, plain).errors.map((i) => i.code), ["no_model_option"]);

    // The same through the CLI, on the flow in the data folder (model m2).
    const ok = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /warning runner model_unlisted at nodes\[0\]\.model/);
    s.agents({});
    writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ log: s.log, models: ["m1"], sessions: [SUBMIT] }));
    const bad = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(bad.code, 0, bad.out);
    assert.match(bad.out, /warning runner needs_substitution at nodes\[0\]\.model: fake does not offer model "m2" \(it offers m1\), so the run needs a substitution/);
    writeFileSync(substitutionsFile(s.data), JSON.stringify({ "fakeInstance/m2": "fake/m9" }));
    const wrong = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(wrong.code, 1, wrong.out);
    assert.match(wrong.out, /NOT READY one v1 .*\n {2}runner unknown_model at nodes\[0\]\.model: fake does not offer model "m9"\. It offers: m1\. Fix "fakeInstance\/m2" in \S+substitutions\.json\./);
    rmSync(substitutionsFile(s.data));
    const picked = await cli(["check", "one", "--runner", "--agent", "fake", "--model", "m1"], s.data, s.dir);
    assert.equal(picked.code, 0, picked.out);
    const listed = await cli(["agents", "--agents", "fake"], s.data, s.dir);
    assert.equal(listed.code, 0, listed.out);
    assert.match(listed.out, /^ready {3}fake \(.*, fake-acp 0\)\n {2}models: m1\n {2}mode: auto, ask$/m);
    assert.equal(s.lines().filter((l) => "text" in l).length, 0, "detection sends no prompt");
    assert.equal((await cli(["check", "one"], s.data, s.dir)).code, 0, "check without --runner starts no agent");
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a missing claude-agent-acp names the tested version and the install command, in readiness, agents and start", async () => {
  const s = setup([SUBMIT]);
  try {
    const empty = join(s.dir, "empty-path");
    mkdirSync(empty);
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ claude: { env: { PATH: empty } } }));
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    flow.nodes[0].model = { instanceId: "claudeAgent", model: "opus" };
    writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
    const hint = `claude-agent-acp is not on PATH; install the Claude Code ACP adapter, tested with version ${CLAUDE_ACP.version}:  ${CLAUDE_ACP.install}`;
    assert.equal(CLAUDE_ACP.install, "npm install -g @agentclientprotocol/claude-agent-acp@0.113.0");
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const check = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(check.code, 1, check.out);
    assert.match(check.out, new RegExp(`runner agent_unavailable at nodes\\[0\\]\\.model: claude cannot run here: ${esc(hint)}\\.`));
    const listed = await cli(["agents", "--agents", "claude"], s.data, s.dir);
    assert.equal(listed.code, 1);
    assert.match(listed.out, new RegExp(`^missing claude: ${esc(hint)}$`, "m"));
    const start = await cli(["start", "one", "--run-id", "r"], s.data, s.dir);
    assert.equal(start.code, 1);
    // The example is another agent whose command is here; with none (as on CI), mapping elsewhere would fail the same way.
    assert.match(start.out, new RegExp(`claudeAgent/opus \\(a\\): claude cannot run here: ${esc(hint)}\n(To run them, map it in \\S+substitutions\\.json, for example  \\{ "claudeAgent/opus": "\\w+" \\}|No agent in the agent config can run here;)`));
    assert.ok(!existsSync(s.runDir));
    // Another agent's missing command names agents.json instead.
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ copilot: { command: [join(empty, "copilot"), "--acp"] } }));
    assert.match((await cli(["agents", "--agents", "copilot"], s.data, s.dir)).out, /missing copilot: .*empty-path\/copilot does not exist; install it, or give copilot an absolute command in agents\.json/);
    // A file on PATH that cannot be run is named as such, not as missing.
    writeFileSync(join(empty, "claude-agent-acp"), "", { mode: 0o644 });
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ claude: { env: { PATH: empty } } }));
    assert.match((await cli(["agents", "--agents", "claude"], s.data, s.dir)).out, /missing claude: .*empty-path\/claude-agent-acp is not an executable file; install the Claude Code ACP adapter/);
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ copilot: { command: ["./bin/copilot"] } }));
    assert.match((await cli(["agents", "--agents", "copilot"], s.data, s.dir)).out, /missing copilot: \.\/bin\/copilot is a relative path; install it, or give copilot an absolute command in agents\.json/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("detection gives up on an agent that does not open a session, and on an abort, and kills it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-agents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const silent = silentAgent(dir);
  const slow = await detectAgents({ mute: { command: silent.command } }, undefined, 500);
  assert.deepEqual(slow.mute, { problem: "no session opened: mute did not open a session within 0.5 seconds" });
  const first = silent.pid();
  assert.ok(first > 0, "the agent started");
  await noneLeft([first]);
  const stop = new AbortController();
  const pending = detectAgents({ mute: { command: silent.command } }, stop.signal);
  for (let i = 0; i < 200 && silent.pid() === first; i++) await wait(50);
  assert.notEqual(silent.pid(), first, "the second agent started");
  stop.abort();
  assert.deepEqual((await pending).mute, { problem: "no session opened: cancelled" });
  await noneLeft([silent.pid()]);
});

test("agents exits non-zero only when none of the agents can run here", async () => {
  const s = setup([SUBMIT]);
  try {
    writeFileSync(join(s.data, "agents.json"), JSON.stringify({ fake: JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8")).fake, claude: { command: [join(s.dir, "none")] } }));
    const out = await cli(["agents", "--agents", "fake,claude"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^ready {3}fake /m);
    assert.match(out.out, /^missing claude: /m);
    await noneLeft(s.pids());
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("check --runner warns that the implement chain's PR draft step runs without its declared pr skill, with the install command, and the flow stays ready", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-skill-check-"));
  const data = join(dir, "data");
  mkdirSync(join(data, "home", ".claude", "skills", "pr"), { recursive: true });
  writeFileSync(join(data, "home", ".claude", "skills", "pr", "SKILL.md"), "# pr\n");
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ log: join(dir, "log.jsonl"), models: ["default", "claude-opus-5-5", "claude-fable-5-2"], sessions: [] } satisfies Scenario));
  // Both agents are the fake, so no real agent starts.
  writeFileSync(join(data, "agents.json"), JSON.stringify({ claude: { command: [process.execPath, FAKE, scenario] }, copilot: { command: [process.execPath, FAKE, scenario] } }));
  // The fake offers neither default asking mode, so this check opts out of approval-required (#127).
  writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
  try {
    const out = await cli(["check", "implement-chain", "--runner"], data, dir);
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /^ready +implement-chain/m);
    // The step declares pr (#45), so the declared-skill warning replaces the decision-9 note for it: one warning, not two.
    assert.match(out.out, /warning runner skill_not_installed at nodes\[\d+\]\.skills: Step "[^"]+" relies on the pr skill, which copilot does not have installed\. Install it with: (copilot plugin marketplace add mattpocock\/skills && )?copilot plugin install mattpocock-skills@mattpocock The step still runs without it and follows its built-in steps\./);
    assert.doesNotMatch(out.out, /skill_missing at nodes\[\d+\]\.prompt: Step "[^"]+" names the pr skill/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Leaves the test process (the server) only variables an agent gets anyway, until the test ends, so a sign-in error's
 * withheld-variable hint (#128) doesn't depend on the tokens in the developer's shell.
 */
const onlyAllowedServerEnv = (t: { after: (fn: () => void) => void }) => {
  const saved = Object.entries(process.env).filter(([n]) => !isAllowed(n));
  for (const [n] of saved) delete process.env[n];
  t.after(() => Object.assign(process.env, Object.fromEntries(saved)));
};

/** Writes a `codex-acp` into `dir`/bin that runs the fake on `dir`/scenario.json, so the hint is the one Codex gets; returns its path. */
const codexAcpShim = (dir: string) => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const shim = join(bin, "codex-acp");
  writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} ${JSON.stringify(join(dir, "scenario.json"))}\n`, { mode: 0o755 });
  return shim;
};

test("the check before the run stops a signed-out Codex with how to sign in, even with no model to check (#117)", async (t) => {
  onlyAllowedServerEnv(t);
  const s = setup([SUBMIT], { auth: { push: ["unauthenticated"], methods: ["API Key", "ChatGPT"] } });
  t.after(() => rmSync(s.dir, { recursive: true, force: true }));
  const codex = { command: [codexAcpShim(s.dir)] };
  await assert.rejects(
    checkModels({ codex }, { default: { agent: "codex" } }),
    /^Error: checking codex before the run: codex is not signed in; sign in with {2}codex login {2}\(the Codex CLI, or {2}npx @openai\/codex login ; add --device-auth on a machine with no browser\), then try again; the run was not started$/,
  );
  assert.ok(s.lines().some((l) => l.auth === "status"), "the check asked auth/status");
  await noneLeft(s.pids());
});

test("a signed-out Codex's check names the shell's withheld tokens after how to sign in (#244)", async (t) => {
  onlyAllowedServerEnv(t);
  // Made-up names with credential endings, so the agent doesn't get them and the hint names them; the values are markers.
  Object.assign(process.env, { AGENTFLOWS_TEST_TOKEN: "marker", AGENTFLOWS_TEST_API_KEY: "marker" });
  t.after(() => {
    delete process.env.AGENTFLOWS_TEST_TOKEN;
    delete process.env.AGENTFLOWS_TEST_API_KEY;
  });
  const s = setup([SUBMIT], { auth: { answer: "unauthenticated" } });
  t.after(() => rmSync(s.dir, { recursive: true, force: true }));
  const err = await checkModels({ codex: { command: [codexAcpShim(s.dir)] } }, { default: { agent: "codex" } }).then(
    () => assert.fail("the check passed"),
    (e: Error) => e,
  );
  assert.equal(
    err.message,
    "checking codex before the run: codex is not signed in; sign in with  codex login  (the Codex CLI, or  npx @openai/codex login ; add --device-auth on a machine with no browser), then try again" +
      ' (agents get only an allowlist of the server\'s environment; codex did not get AGENTFLOWS_TEST_API_KEY, AGENTFLOWS_TEST_TOKEN. If it needs one, add it to "codex".env in agents.json)' +
      "; the run was not started",
  );
  assert.ok(!err.message.includes("marker"), "no value is shown");
  await noneLeft(s.pids());
});
