import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentNode, Flow } from "../src/model/flow.ts";
import { CLAUDE_ACP, DEFAULT_AGENTS, agentOf, checkModels, checkRunner as checkRunnerIn, detectAgents, limitAgents, loadAgents, resolveModels } from "../src/runner/agents.ts";
import { alive, readRun } from "../src/runner/host.ts";
import { FAKE_MODES, type Scenario, type SessionScript } from "./fixtures/fake-acp/agent.ts";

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
const checkRunner = (flow: Flow, config: Parameters<typeof checkRunnerIn>[2], detected: Parameters<typeof checkRunnerIn>[3], mode?: Parameters<typeof checkRunnerIn>[4], pick = {}, more: Flow[] = []) =>
  checkRunnerIn(flow.id, new Map([flow, ...more].map((f) => [f.id, f])), config, detected, mode, pick);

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
  const runDir = join(data, "runs", "r");
  return { dir, data, log, agents, runDir, lines: () => readLines(log), pids: () => readLines(log).flatMap((l) => ("pid" in l ? [l.pid as number] : [])) };
}

const cli = (args: string[], data: string, cwd: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], { cwd, env: { ...process.env, AGENTFLOWS_HOME: data, T3CODE_HOME: join(data, "t3") } }, (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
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
  assert.equal(agentOf(config, "codex"), undefined);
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
  assert.throws(() => limitAgents(DEFAULT_AGENTS, ["claude", "codex"]), /no agent codex in the agent config; it has claude, copilot/);
  assert.deepEqual(Object.keys(limitAgents(DEFAULT_AGENTS, ["copilot"])), ["copilot"]);
});

test("each step's model resolves through ids and aliases, --agent puts every step on one agent, and an agent left out stops the start", () => {
  const flow = (sel: Flow["model"]) => new Map([["one", { ...oneStep("/p", "x"), model: sel, nodes: [{ id: "a", kind: "agent", name: "a", prompt: "x", exits: [] }, { id: "b", kind: "agent", name: "b", prompt: "y", exits: [], model: { instanceId: "acpRegistry_github_copilot", model: "gpt" } }] } as Flow]]);
  const lib = flow({ instanceId: "claudeAgent", model: "opus" });
  assert.deepEqual(resolveModels("one", lib, DEFAULT_AGENTS, {}), { "claudeAgent/opus": { agent: "claude", model: "opus" }, "acpRegistry_github_copilot/gpt": { agent: "copilot", model: "gpt" } });
  assert.deepEqual(resolveModels("one", lib, DEFAULT_AGENTS, { agent: "claude", model: "haiku" }), { "claudeAgent/opus": { agent: "claude", model: "haiku" }, "acpRegistry_github_copilot/gpt": { agent: "claude", model: "haiku" } });
  assert.throws(() => resolveModels("one", lib, limitAgents(DEFAULT_AGENTS, ["claude"]), {}), /a step uses "acpRegistry_github_copilot", which no agent in the config \(claude\) answers to/);
  assert.throws(() => resolveModels("one", lib, DEFAULT_AGENTS, { model: "haiku" }), /--model needs --agent/);
  assert.throws(() => resolveModels("one", lib, limitAgents(DEFAULT_AGENTS, ["claude"]), { agent: "copilot" }), /--agent copilot is not in the agent config \(claude\)/);
  assert.deepEqual(resolveModels("one", flow(undefined), DEFAULT_AGENTS, { agent: "copilot" }), { default: { agent: "copilot" }, "acpRegistry_github_copilot/gpt": { agent: "copilot" } });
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
  try {
    const out = await cli(["start", "one", "--agent", "fake", "--model", "cheap", "--run-id", "r"], s.data, s.dir);
    assert.equal(out.code, 0, out.out);
    assert.equal(JSON.parse(readFileSync(join(s.runDir, "start.json"), "utf8")).agent, "fake");
    // A command-flag model cannot be checked before the run, so the agent starts once, for the step.
    assert.deepEqual(s.lines().filter((l) => "args" in l), [{ args: ["--model", "cheap"] }]);
    assert.equal(readRun(s.runDir)!.run.status, "completed");
    const model = readLines(join(s.runDir, "steps", "a.jsonl")).find((l) => l.kind === "model");
    // The fake reports its own current model, so the mismatch shows; Copilot reports none, which reads "not reported by the agent".
    assert.deepEqual([model.requested, model.via, model.reported], ["cheap", "command flag --model", "m1"]);
    s.agents({});
    const missing = await cli(["start", "one", "--agent", "fake", "--model", "cheap", "--run-id", "r2"], s.data, s.dir);
    assert.equal(missing.code, 1);
    assert.match(missing.out, /checking fake before the run: fake does not offer model cheap; it offers m1, m2\. A run keeps the models it started with, so start a new run, for example with --agent fake --model m1; the run was not started/);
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
    assert.match(out.out, /one: a step uses "fakeInstance", which no agent in the config \(claude\) answers to; pick one with --agent/);
    assert.ok(!existsSync(s.runDir));
    assert.match((await cli(["start", "one", "--agents", "fake,codex"], s.data, s.dir)).out, /no agent codex in the agent config/);
    assert.match((await cli(["start", "one", "--agents", ""], s.data, s.dir)).out, /--agents needs at least one agent id/);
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
    for (let i = 0; i < 200 && prompts().length < 1; i++) await wait(50);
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
    assert.deepEqual(checkRunner(flow("m2"), config, detected), { errors: [], warnings: [] });
    assert.deepEqual(checkRunner(flow("m3"), config, detected).errors, [
      { code: "unknown_model", path: "nodes[0].model", message: `fake does not offer model "m3". It offers: m1, m2. Start with --agent fake --model m1 to run every step on it.` },
    ]);
    // --agent and --model resolve as start does: every step on that agent, with that model.
    assert.deepEqual(checkRunner(flow("m3"), config, detected, undefined, { agent: "fake", model: "m2" }).errors, []);
    assert.deepEqual(checkRunner(flow("m3"), config, detected, undefined, { agent: "fake" }).errors, []);
    assert.deepEqual(checkRunner(flow("m3"), config, detected, undefined, { agent: "fake", model: "m9" }).errors.map((i) => [i.code, i.path]), [["unknown_model", "nodes[0]"]]);
    assert.throws(() => checkRunner(flow("m2"), config, detected, undefined, { model: "m2" }), /--model needs --agent/);
    // A subflow's steps count, as start resolves them. A step that continues another step's session runs on that step's
    // agent, so only the opener counts; a step that continues its own session opens it on its first visit, so it counts.
    const child: Flow = { ...oneStep(s.dir, "Do it.", { instanceId: "nope", model: "m2" }), id: "child", name: "child" };
    const parent: Flow = {
      ...flow("m2"), id: "parent", name: "parent", start: ["sub"],
      nodes: [{ id: "sub", kind: "subflow", name: "sub", flow: "child" }, { id: "end", kind: "end", name: "end" }],
      edges: [{ from: "sub", exit: "done", to: "end" }],
    };
    assert.deepEqual(checkRunner(parent, config, detected, undefined, {}, [child]).errors.map((i) => [i.code, i.path]), [["agent_unknown", "child: nodes[0].model"]]);
    const continued = flow("m2");
    continued.nodes.splice(1, 0, { id: "b", kind: "agent", name: "b", prompt: "More.", continueThreadOf: "a", exits: [{ id: "done", name: "Done" }] });
    continued.edges = [{ from: "a", exit: "done", to: "b" }, { from: "b", exit: "done", to: "end" }];
    assert.deepEqual(checkRunner(continued, config, detected), { errors: [], warnings: [] });
    const { model: _, ...a } = flow("m2").nodes[0] as AgentNode;
    const loop: Flow = { ...flow("m2"), model: { instanceId: "fakeInstance", model: "m3" }, nodes: [{ ...a, continueThreadOf: "a" }, flow("m2").nodes[1]] };
    assert.deepEqual(checkRunner(loop, config, detected).errors.map((i) => [i.code, i.path]), [["unknown_model", "model"]]);
    const other = oneStep(s.dir, "Do it.", { instanceId: "elsewhere", model: "m2" });
    assert.deepEqual(checkRunner(other, config, detected).errors.map((i) => i.code), ["agent_unknown"]);
    // approval-required, as the per-user default or set on the step, needs the asking mode the agent offers.
    assert.deepEqual(checkRunner(flow("m2"), config, detected, "approval-required").errors, []);
    assert.deepEqual(checkRunner(flow("m2"), { fake }, detected, "approval-required").errors.map((i) => [i.code, i.path]), [["no_asking_mode", "nodes[0]"]]);
    const asking = { ...flow("m2"), nodes: flow("m2").nodes.map((n) => (n.kind === "agent" ? { ...n, runtimeMode: "approval-required" as const } : n)) };
    const noAsk = { fake: { ...fake, modes: { "approval-required": { option: "mode", value: "never" } } } };
    assert.deepEqual(checkRunner(asking, noAsk, detected).errors.map((i) => [i.code, i.path]), [["asking_mode_unoffered", "nodes[0].runtimeMode"]]);
    // An agent with no model option takes its model as a command flag (Copilot), so the model is not checked.
    s.agents({ modelArg: "--model" });
    writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ log: s.log, sessions: [SUBMIT] }));
    const flagged = { fake: { ...fake, modelArg: "--model" } };
    const plain = await detectAgents(flagged);
    assert.equal(plain.fake.models, undefined);
    assert.deepEqual(checkRunner(flow("anything"), flagged, plain), {
      errors: [],
      warnings: [{ code: "model_unlisted", path: "nodes[0].model", message: `fake lists no models over ACP and takes its model through --model, so "anything" was not checked.` }],
    });
    assert.deepEqual(checkRunner(flow("anything"), { fake }, plain).errors.map((i) => i.code), ["no_model_option"]);

    // The same through the CLI, on the flow in the data folder (model m2).
    const ok = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /warning runner model_unlisted at nodes\[0\]\.model/);
    s.agents({});
    writeFileSync(join(s.dir, "scenario.json"), JSON.stringify({ log: s.log, models: ["m1"], sessions: [SUBMIT] }));
    const bad = await cli(["check", "one", "--runner"], s.data, s.dir);
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /NOT READY one v1 .*\n {2}runner unknown_model at nodes\[0\]\.model: fake does not offer model "m2"\. It offers: m1\. Start with --agent fake --model m1/);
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
    assert.match(start.out, new RegExp(`checking claude before the run: ${esc(hint)}; the run was not started`));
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
