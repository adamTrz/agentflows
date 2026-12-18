import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { RunSummary, RunView } from "../src/model/run.ts";
import { openHome } from "../src/home.ts";
import { agentRuns } from "../src/runs/agent-runs.ts";
import { createRunSource, type Transcript } from "../src/runs/run-source.ts";
import { runCost, type RunCost } from "../src/runs/run-usage.ts";
import type { UsageHistory } from "../src/runs/usage-history.ts";
import { refuseForeign, startServer } from "../src/server/server.ts";
import { producedIn } from "../src/runs/produced.ts";
import { simRuns } from "../src/runs/sim-runs.ts";
import { alive, readRun } from "../src/runner/host.ts";
import { cancelRun } from "../src/runner/runner.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";
import { substitutionsFile } from "../src/runner/substitutions.ts";
import type { Question } from "../web/src/substitution.ts";
import type { Scenario, Turn } from "./fixtures/fake-acp/agent.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;
const FAKE = join(repo, "test/fixtures/fake-acp/agent.ts");
const PR = "https://github.com/adamTrz/agentflows-playground/pull/7";
const USAGE = { inputTokens: 10, outputTokens: 120, cachedReadTokens: 2000, cachedWriteTokens: 300, totalTokens: 2430 };

const TURN: Turn = { say: "Opened the PR.", submit: [{ exit: "done", message: `Done.\nProduced: ${PR}` }], usage: USAGE, cost: 0.012 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Agent step `a` on the fake agent, then a Human step `h` (`ask`) or subflow `two` with its own agent step `b` (`sub`). */
function flows(project: string, then: "end" | "ask" | "sub" | "thread"): Flow[] {
  const base = { format: "agentflows/v1" as const, version: 1, inputs: [], project, model: { instanceId: "fakeInstance", model: "m2" } };
  const a = { id: "a", kind: "agent" as const, name: "Do it", prompt: "Do it.", exits: [{ id: "done", name: "Done" }] };
  const end = { id: "end", kind: "end" as const, name: "Shipped" };
  const next = {
    end: { nodes: [], edges: [{ from: "a", exit: "done", to: "end" }] },
    ask: {
      nodes: [{ id: "h", kind: "human" as const, name: "Check", title: "Ship it?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }] }],
      edges: [{ from: "a", exit: "done", to: "h" }, { from: "h", exit: "yes", to: "end" }, { from: "h", exit: "no", to: "end" }],
    },
    sub: { nodes: [{ id: "s", kind: "subflow" as const, name: "Two", flow: "two" }], edges: [{ from: "a", exit: "done", to: "s" }, { from: "s", exit: "end2", to: "end" }] },
    thread: {
      nodes: [{ ...a, id: "b", name: "Do more", prompt: "Do more.", continueThreadOf: "a" }],
      edges: [{ from: "a", exit: "done", to: "b" }, { from: "b", exit: "done", to: "end" }],
    },
  }[then];
  const one: Flow = { ...base, id: "one", name: "One", start: ["a"], nodes: [a, ...next.nodes, end], edges: next.edges };
  const two: Flow = {
    ...base, id: "two", name: "Two", start: ["b"],
    nodes: [{ ...a, id: "b", name: "Do more" }, { id: "end2", kind: "end", name: "Done" }],
    edges: [{ from: "b", exit: "done", to: "end2" }],
  };
  return then === "sub" ? [one, two] : [one];
}

/**
 * A data folder with flow `one` and agent `fake` in agents.json; each fake session plays `turns` (by default one turn
 * that submits a result naming a PR) and logs its pids. Runs registered with `stops` are cancelled and waited for
 * before the folder is removed, so no runner outlives a failed test.
 */
function setup(t: test.TestContext, then: "end" | "ask" | "sub" | "thread" = "end", turns: Turn[] = [TURN]) {
  const dir = mkdtempSync(join(tmpdir(), "flows-agent-runs-"));
  const data = join(dir, "data");
  const runsDir = join(data, "runs");
  const stops: string[] = [];
  t.after(async () => {
    for (const runId of stops) {
      try {
        cancelRun(runsDir, runId, "test ended");
      } catch {}
      for (let i = 0; i < 100 && !readRun(join(runsDir, runId))?.run.endedAt; i++) await wait(100);
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const project = join(dir, "project");
  mkdirSync(join(data, "flows"), { recursive: true });
  mkdirSync(project);
  const scenario = join(dir, "scenario.json");
  const log = join(dir, "log.jsonl");
  // Sessions are kept in a file and offered through session/load, so a step can continue another's.
  writeFileSync(scenario, JSON.stringify({ log, state: join(dir, "state.json"), continues: "load", models: ["m1", "m2"], sessions: [{ name: "pr", turns }] } satisfies Scenario));
  for (const f of flows(project, then)) writeFileSync(join(data, "flows", `${f.id}.flow.json`), JSON.stringify(f));
  writeFileSync(join(data, "agents.json"), JSON.stringify({ fake: { command: [process.execPath, FAKE, scenario], aliases: ["fakeInstance"] } }));
  // The fake agent has no asking mode, so these runs opt out of the approval-required default (#127); the tests that set a mode write their own.
  writeFileSync(join(data, "config.json"), JSON.stringify({ runtimeMode: "full-access" }));
  const pids = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).flatMap((l) => ("pid" in l ? [l.pid as number] : [])) : []);
  return { dir, data, runsDir, stops, pids };
}

const startCli = (data: string, cwd: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "start", "one", "--run-id", "r"], { cwd, env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
    ),
  );

test("the runner adapter reads a run folder made on the fake ACP agent: tags, usage, PRs and the transcript", async (t) => {
  const s = setup(t);
  const out = await startCli(s.data, s.dir);
  assert.equal(out.code, 0, out.out);
  const runner = agentRuns(s.runsDir);
  assert.deepEqual([runner.has("r"), simRuns(s.runsDir).has("r"), runner.has("../r")], [true, false, false]);

  const source = createRunSource([simRuns(s.runsDir), runner, memoryRuns("t3", [memoryRun({ runId: "t-1" })]).adapter]);
  const listed = (await source.list()).map((r) => [r.run.runId, r.source, r.engine, r.agents]);
  assert.deepEqual(listed, [["r", "runner", "runner", ["fake"]], ["t-1", "t3", "t3", []]]);

  const detail = await source.detail("r");
  assert.deepEqual([detail.run.status, detail.source, detail.engine, detail.agents], ["completed", "runner", "runner", ["fake"]]);
  assert.deepEqual([detail.models, detail.agent], [{ "fakeInstance/m2": { agent: "fake", model: "m2" } }, undefined]);
  const step = detail.steps.find((x) => x.name === "a")!;
  assert.deepEqual(step.usage, { ...USAGE, cost: { amount: 0.012, currency: "USD" } });
  assert.deepEqual(
    producedIn(detail.steps, detail.run.startedAt).map((p) => [p.target, p.step]),
    [[PR, "a"]],
  );

  const transcript = await source.transcript("r", "a");
  assert.deepEqual([transcript.agent, transcript.model, transcript.sessionIds], ["fake", "m2", [step.threadId]]);
  assert.ok(transcript.lines.some((l) => l.kind === "prompt" && String(l.text).includes("Do it.")));
  assert.ok(transcript.lines.some((l) => l.kind === "submitted"));
  await assert.rejects(source.transcript("r", "../../start"), /has no step/);
  await assert.rejects(source.transcript("r", "missing"), /no transcript yet/);
  await assert.rejects(source.transcript("t-1", "a"), /keeps no transcript/);

  const [usage, ...more] = await source.usage();
  assert.equal(more.length, 0);
  assert.deepEqual({ ...usage, agents: usage.agents.map(({ ms, ...a }) => (assert.ok(ms >= 0), a)) }, {
    runId: "r", workflow: "flow-one", status: "completed", startedAt: detail.run.startedAt, endedAt: detail.run.endedAt, input: {},
    agents: [{ runId: "r", step: "a", agent: "fake", model: "m2", turns: 1, counted: 1, inputTokens: 10, outputTokens: 120, cost: { amount: 0.012, currency: "USD" }, context: 2430, window: 200000 }],
  });
});

/** Starts the server on its own adapters over the data folder, with no T3. */
async function serve(t: test.TestContext, { data, stops }: { data: string; stops: string[] }) {
  const server = startServer({ home: openHome(data), token: "test-token", port: 0, workflowsDir: null, t3Cli: null, notify: () => {} });
  // fetch reuses its kept-alive socket. A test process stalled past the server's 5 s idle limit sends on a socket the
  // server has just closed, and gets ECONNRESET (#428), so the idle limit is well past any stall a busy machine makes.
  server.keepAliveTimeout = 120_000;
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: body ? JSON.stringify(body) : undefined });
    const data = (await res.json()) as T;
    if (method === "POST" && /\/runs$/.test(path) && res.ok) stops.push((data as { runId: string }).runId);
    return { status: res.status, data };
  };
  /** The run's detail once `check` passes on it. */
  const until = async (runId: string, check: (d: RunView) => boolean, ms = 20000) => {
    for (const end = Date.now() + ms; ; ) {
      const { data: d } = await call<RunView>("GET", `/api/runs/${runId}`);
      if (d.run && check(d)) return d;
      if (Date.now() > end) throw new Error(`run ${runId} timed out: ${JSON.stringify(d.run ?? d)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  return { call, until, base };
}

test("the server starts a run on a named agent, lists it tagged, answers its question and serves its transcript and usage", async (t) => {
  const s = setup(t, "ask");
  const { call, until } = await serve(t, s);
  const { data: settings } = await call<{ t3Cli: boolean; agents: string[]; agentsError: string | null }>("GET", "/api/settings");
  assert.deepEqual([settings.t3Cli, settings.agents, settings.agentsError], [false, ["claude", "copilot", "codex", "fake"], null]);
  const bad = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "nobody" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /--agent nobody is not in the agent config \(claude, copilot, codex, fake\)/);

  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "fake", model: "m2" });
  // The start returns once the run is on disk, so the canvas it opens finds it.
  const first = await call<RunView>("GET", `/api/runs/${started.runId}`);
  assert.deepEqual([first.status, first.data.source], [200, "runner"]);
  const waiting = await until(started.runId, (d) => d.run.status === "waiting");
  assert.deepEqual([waiting.source, waiting.engine, waiting.agents, waiting.agent, waiting.models], ["runner", "runner", ["fake"], "fake", { "fakeInstance/m2": { agent: "fake", model: "m2" } }]);
  assert.deepEqual(waiting.produced?.map((p) => p.target), [PR]);
  const { data: list } = await call<RunSummary[]>("GET", "/api/runs");
  assert.deepEqual(list.map((r) => [r.runId, r.source, r.engine, r.agents, r.needsYou]), [[started.runId, "runner", "runner", ["fake"], true]]);

  const ask = waiting.steps.find((x) => x.kind === "ask" && x.status === "running")!;
  assert.equal((await call("POST", `/api/runs/${started.runId}/answer`, { step: ask.name, choice: "yes" })).status, 200);
  const done = await until(started.runId, (d) => d.run.status === "completed");
  assert.equal((done.run.result as { ending: string }).ending, "end");

  const { data: transcript } = await call<Transcript>("GET", `/api/runs/${started.runId}/transcript/a`);
  assert.deepEqual([transcript.agent, transcript.model], ["fake", "m2"]);
  const { data: usage } = await call<{ available: boolean; runs: any[] }>("GET", "/api/usage");
  assert.equal(usage.available, true);
  assert.deepEqual(
    usage.runs.map((r) => [r.runId, r.engine, r.agents.map((a: any) => [a.agent, a.model, a.inputTokens, a.outputTokens, a.cost?.amount, a.context])]),
    [[started.runId, "runner", [["fake", "m2", 10, 120, 0.012, 2430]]]],
  );
  // The history (#430): the last 30 days by day by default, today's bucket holding the run, split by agent and model.
  const { data: history } = await call<{ t3: boolean; dataFolder: string; history: UsageHistory; runs: { runId: string; bucket: string }[] }>("GET", "/api/usage");
  assert.deepEqual([history.t3, history.dataFolder, history.history.range, history.history.unit, history.history.buckets.length], [false, openHome(s.data).dir, "30d", "day", 30]);
  const today = history.history.buckets.at(-1)!;
  assert.deepEqual([today.runIds, today.runs, today.inputTokens, today.costs, today.unpriced], [[started.runId], 1, 10, [{ amount: 0.012, currency: "USD" }], 0]);
  assert.deepEqual([Object.keys(today.byAgent), Object.keys(today.byModel)], [["fake"], ["m2"]]);
  assert.deepEqual(history.runs.map((r) => [r.runId, r.bucket]), [[started.runId, today.key]]);
  const { data: monthly } = await call<{ history: UsageHistory }>("GET", "/api/usage?range=all&by=month");
  assert.deepEqual([monthly.history.unit, monthly.history.runs], ["month", 1]);
  const { data: elsewhere } = await call<{ history: UsageHistory; runs: unknown[] }>("GET", `/api/usage?project=${encodeURIComponent("/nowhere/else")}`);
  assert.deepEqual([elsewhere.history.runs, elsewhere.runs], [0, []]);
  const badRange = await call<{ error: string }>("GET", "/api/usage?range=1y");
  assert.deepEqual([badRange.status, badRange.data.error], [400, 'Unknown range "1y": use 7d, 30d, 90d, all.']);
});

test("the server cancels a run mid agent turn: the run ends cancelled with the reason and the agent's processes are gone", async (t) => {
  const s = setup(t, "ask", [{ hang: true, stubborn: true }, TURN]);
  const { call, until } = await serve(t, s);
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner" });
  await until(started.runId, (d) => d.steps.some((x) => x.name === "a" && x.threadId));
  assert.equal((await call("POST", `/api/runs/${started.runId}/cancel`, { reason: "Wrong ticket." })).status, 200);
  const cancelled = await until(started.runId, (d) => d.run.status === "cancelled");
  assert.equal(cancelled.run.detail, "Wrong ticket.");
  assert.equal((await call("POST", `/api/runs/${started.runId}/cancel`, { reason: "Again." })).status, 409);
  const pids = s.pids();
  assert.ok(pids.length >= 2, "the agent and its stubborn child logged their pids");
  for (let i = 0; i < 100 && pids.some(alive); i++) await wait(100);
  assert.deepEqual(pids.filter(alive), [], "agent processes left behind");
});

test("a server-started run continues a step's session in a later step, and serves both transcripts", async (t) => {
  const s = setup(t, "thread");
  const { call, until } = await serve(t, s);
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner" });
  const done = await until(started.runId, (d) => !!d.run.endedAt);
  assert.equal(done.run.status, "completed", String(done.run.detail));
  const [a, b] = ["a", "b"].map((n) => done.steps.find((x) => x.name === n)!);
  assert.equal(b.threadId, a.threadId, "b continued a's session");
  const { data: transcript } = await call<Transcript>("GET", `/api/runs/${started.runId}/transcript/b`);
  assert.deepEqual([transcript.agent, transcript.model, transcript.sessionIds], ["fake", "m2", [a.threadId]]);
  assert.ok(transcript.lines.some((l) => l.kind === "resuming" && l.method === "session/load"));
});

test("a subflow's agent steps count in the usage of the run that started it, each labelled with its own run", async (t) => {
  const s = setup(t, "sub");
  const { call, until } = await serve(t, s);
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner" });
  const done = await until(started.runId, (d) => d.run.status === "completed");
  const child = done.children[0].runId;
  assert.equal(child, `${started.runId}.s`);
  const { data: usage } = await call<{ runs: { runId: string; agents: { runId: string; step: string; inputTokens: number }[] }[] }>("GET", "/api/usage");
  assert.deepEqual(
    usage.runs.map((r) => [r.runId, r.agents.map((a) => [a.runId, a.step, a.inputTokens])]),
    [[started.runId, [[started.runId, "a", 10], [child, "b", 10]]]],
  );
  const { data: transcript } = await call<Transcript>("GET", `/api/runs/${encodeURIComponent(child)}/transcript/b`);
  assert.equal(transcript.agent, "fake");

  // #381: the run page and the run list show the run's total, its subflow run's steps included.
  const both = { steps: 2, inputTokens: 20, outputTokens: 240, totalTokens: 2 * USAGE.totalTokens, costs: [{ amount: 0.024, currency: "USD" }], costMissing: false, heavy: [] };
  const { data: listed } = await call<{ runId: string; cost: RunCost | null }[]>("GET", "/api/runs");
  assert.deepEqual(listed.map((r) => [r.runId, r.cost]), [[started.runId, { ...both, turns: 0 }]]);
  const { data: page } = await call<RunView & { cost: RunCost | null }>("GET", `/api/runs/${started.runId}`);
  assert.deepEqual(page.cost, { ...both, turns: 2 });
  const { data: childPage } = await call<RunView & { cost: RunCost | null }>("GET", `/api/runs/${encodeURIComponent(child)}`);
  assert.deepEqual([childPage.cost?.steps, childPage.cost?.totalTokens], [1, USAGE.totalTokens]);
});

test("a caller that goes away during the check before the run closes the agent it started, and no run is made", async (t) => {
  const s = setup(t);
  const pidFile = join(s.dir, "silent.pid");
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  // An agent that never answers, so the check waits on it until the caller leaves.
  const silent = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 60000)`];
  writeFileSync(join(s.data, "agents.json"), JSON.stringify({ fake: { command: silent, aliases: ["fakeInstance"] } }));
  t.after(() => {
    try {
      if (pid()) process.kill(-pid(), "SIGKILL");
    } catch {}
  });
  const { base } = await serve(t, s);
  const leave = new AbortController();
  const request = fetch(`${base}/api/flows/one/runs`, { method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify({ mode: "runner" }), signal: leave.signal });
  for (let i = 0; i < 200 && !pid(); i++) await wait(50);
  assert.ok(pid() > 0, "the check started the agent");
  leave.abort();
  await assert.rejects(request);
  for (let i = 0; i < 100 && alive(pid()); i++) await wait(100);
  assert.equal(alive(pid()), false, "the agent was left running");
  assert.deepEqual(readdirRuns(s.runsDir), [], "no run was made");
});

test("a broken agents.json shows on the page as its path only: the parser's quote of the file, an env secret in it, does not", async (t) => {
  const s = setup(t);
  const secret = "sk-ant-api03-ABCDEFGHIJKLMN";
  writeFileSync(join(s.data, "agents.json"), `{"fake":{"command":["x"],"env":{"K":${secret}}}}`);
  const errors: unknown[] = [];
  t.mock.method(console, "error", (e: unknown) => void errors.push(e));
  // Whether the parser's own message quotes the file differs by Node version; what is checked is that the page never gets it.
  const { call } = await serve(t, s);
  const { data } = await call<{ agents: string[]; agentsError: string | null }>("GET", "/api/settings");
  assert.deepEqual([data.agents, data.agentsError], [[], `${join(s.data, "agents.json")} is not valid JSON`]);
  assert.ok(!JSON.stringify(data).includes("sk-ant"));
  const logged = errors.find((e): e is Error => e instanceof Error && /agents\.json is not valid JSON/.test(e.message));
  assert.equal((logged?.cause as Error | undefined)?.name, "SyntaxError");
});

test("the start route refuses a malformed agent, model or agent list, and a model that would be a flag", async (t) => {
  const s = setup(t);
  const { call } = await serve(t, s);
  const cases: [object, RegExp][] = [
    [{ agent: 5 }, /agent is a name/],
    [{ agent: "__proto__" }, /not in the agent config/],
    [{ agents: "fake" }, /agents lists agent names/],
    [{ agents: [] }, /needs at least one agent/],
    [{ agents: ["nobody"] }, /no agent nobody/],
    [{ agent: "fake", agents: ["claude"] }, /fake is not in the agent config \(claude\)/],
    [{ model: "m2" }, /needs --agent/],
    [{ agent: "fake", model: "--allow-all-tools" }, /model is a name/],
    [{ agent: "fake", model: "m 2" }, /model is a name/],
    [{ agent: "fake", model: "m9" }, /does not offer model m9/],
  ];
  for (const [body, error] of cases) {
    const res = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", ...body });
    assert.deepEqual([JSON.stringify(body), res.status], [JSON.stringify(body), 400]);
    assert.match(res.data.error, error);
  }
  assert.deepEqual(readdirRuns(s.runsDir), [], "no refused start left a run behind");
});

test("the start route refuses a missing claude-agent-acp with the install command and tested version, and makes no run", async (t) => {
  const s = setup(t);
  const empty = join(s.dir, "empty-path");
  mkdirSync(empty);
  const agents = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8"));
  writeFileSync(join(s.data, "agents.json"), JSON.stringify({ ...agents, claude: { env: { PATH: empty } } }));
  const { call } = await serve(t, s);
  const res = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "claude" });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /checking claude before the run: claude-agent-acp is not on PATH; install the Claude Code ACP adapter, tested with version 0\.113\.0: {2}npm install -g @agentclientprotocol\/claude-agent-acp@0\.113\.0; the run was not started/);
  assert.deepEqual(readdirRuns(s.runsDir), [], "no run folder");
});

test("the start route resolves steps through substitutions.json, and a malformed one is the caller's 400 naming the file", async (t) => {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  flow.model = { instanceId: "acpRegistry_github_copilot", model: "gpt" };
  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify(flow));
  const { call, until } = await serve(t, s);
  writeFileSync(join(s.data, "substitutions.json"), "{");
  const broken = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"] });
  assert.equal(broken.status, 400);
  assert.match(broken.data.error, /substitutions\.json: .*; it holds an object such as/);
  assert.deepEqual(readdirRuns(s.runsDir), []);
  writeFileSync(join(s.data, "substitutions.json"), JSON.stringify({ "acpRegistry_github_copilot/gpt": "fake/m1" }));
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"] });
  assert.deepEqual(JSON.parse(readFileSync(join(s.runsDir, started.runId, "start.json"), "utf8")).models, { "acpRegistry_github_copilot/gpt": { agent: "fake", model: "m1", by: "substitution" } });
  const done = await until(started.runId, (d) => d.run.status === "completed");
  assert.deepEqual(done.steps.find((x) => x.name === "a")?.ran?.substitution, { from: "acpRegistry_github_copilot/gpt", to: "fake/m1" });
});

test("a step on the agent's default model shows the model the agent reports in its transcript and usage", async (t) => {
  const s = setup(t);
  // The step's model names an agent other than fake, so "every step on fake" runs it on fake's default (#528).
  const fake = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8")).fake;
  writeFileSync(join(s.data, "agents.json"), JSON.stringify({ fake: { ...fake, aliases: [] } }));
  const { call, until } = await serve(t, s);
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "fake" });
  await until(started.runId, (d) => d.run.status === "completed");
  const { data: transcript } = await call<Transcript>("GET", `/api/runs/${started.runId}/transcript/a`);
  assert.deepEqual([transcript.agent, transcript.model], ["fake", "m1"]);
  const { data: usage } = await call<{ runs: any[] }>("GET", "/api/usage");
  assert.deepEqual(usage.runs.flatMap((r) => r.agents.map((a: any) => [a.agent, a.model])), [["fake", "m1"]]);
});

const readdirRuns = (runsDir: string) => (existsSync(runsDir) ? readdirSync(runsDir).filter((d) => d.startsWith("run-")) : []);

test("a change from another site, or not sent as JSON, is refused before it reaches a route", async (t) => {
  const s = setup(t);
  const { base } = await serve(t, s);
  const post = (headers: Record<string, string>) => fetch(`${base}/api/flows/one/runs`, { method: "POST", headers: { authorization: "Bearer test-token", ...headers }, body: JSON.stringify({ mode: "runner", agent: "fake" }) });
  const own = base.replace("http://", "");
  const foreign: Record<string, string>[] = [
    { origin: "http://evil.example", "content-type": "text/plain" },
    { origin: "http://evil.example", "content-type": "application/json" },
    { "content-type": "text/plain" },
    {},
  ];
  for (const headers of foreign) {
    const res = await post(headers);
    assert.deepEqual([JSON.stringify(headers), res.status], [JSON.stringify(headers), 403]);
  }
  assert.deepEqual(readdirRuns(s.runsDir), [], "a refused change started no run");
  assert.equal(refuseForeign({ method: "GET", headers: { host: "evil.example:4747" } }), "Flows answers only requests to 127.0.0.1 or localhost.");
  assert.equal(refuseForeign({ method: "GET", headers: { host: own } }), null);
  assert.equal(refuseForeign({ method: "POST", headers: { host: "localhost:5173", origin: "http://localhost:5173", "content-type": "application/json; charset=utf-8" } }), null);
  assert.equal(refuseForeign({ method: "POST", headers: { host: own, "content-type": "application/json" } }), null);
  const res = await post({ origin: base, "content-type": "application/json" });
  assert.equal(res.status, 200);
  s.stops.push(((await res.json()) as { runId: string }).runId);
});

test("a run folder is on real agents only when its top-level run's start.json records agents and models", (t) => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-kinds-"));
  t.after(() => rmSync(runsDir, { recursive: true, force: true }));
  const folder = (runId: string, start?: string) => {
    mkdirSync(join(runsDir, runId));
    writeFileSync(join(runsDir, runId, "run.json"), JSON.stringify(memoryRun({ runId })));
    if (start !== undefined) writeFileSync(join(runsDir, runId, "start.json"), start);
  };
  folder("old");
  folder("empty", "");
  folder("cut", '{"workflow": "flow-one", "age');
  folder("sim", JSON.stringify({ workflow: "flow-one", hash: "h", payload: {}, agent: "sim" }));
  folder("models-only", JSON.stringify({ workflow: "flow-one", hash: "h", payload: {}, models: {} }));
  folder("real", JSON.stringify({ workflow: "flow-one", hash: "h", payload: {}, agents: {}, models: {} }));
  folder("real.k");
  const sim = simRuns(runsDir);
  const runner = agentRuns(runsDir);
  const kinds = ["old", "empty", "cut", "sim", "models-only", "real", "real.k"].map((id) => [id, sim.has(id), runner.has(id)]);
  assert.deepEqual(kinds, [
    ["old", true, false],
    ["empty", true, false],
    ["cut", true, false],
    ["sim", true, false],
    ["models-only", true, false],
    ["real", false, true],
    ["real.k", false, true],
  ]);
});

test("a start with a model no agent here answers returns the question, and the saved answer applies to the next start of any flow", async (t) => {
  const s = setup(t);
  const key = "acpRegistry_github_copilot/gpt";
  const onCopilot = (id: string, name: string) => {
    const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
    writeFileSync(join(s.data, "flows", `${id}.flow.json`), JSON.stringify({ ...flow, id, name, model: { instanceId: "acpRegistry_github_copilot", model: "gpt" } }));
  };
  onCopilot("one", "One");
  onCopilot("other", "Other");
  writeFileSync(substitutionsFile(s.data), JSON.stringify({ "claudeAgent/kept": "claude" }));
  const { call, until } = await serve(t, s);

  const asked = await call<{ error: string; question: Question }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"] });
  assert.equal(asked.status, 409, JSON.stringify(asked.data));
  assert.deepEqual(asked.data.question, {
    file: substitutionsFile(s.data),
    asks: [{ key, why: 'no agent in the agent config (fake) answers to "acpRegistry_github_copilot"', steps: ["Do it"] }],
    agents: [{ id: "fake", problem: null }],
  });
  assert.deepEqual(readdirRuns(s.runsDir), []);

  const refused: [unknown, RegExp][] = [
    [{ "claudeAgent/other": "fake" }, /no step of this flow uses "claudeAgent\/other"/],
    [{ [key]: "nobody/m1" }, /must map to an agent in the config \(fake\)/],
    [{ [key]: "fake/-x" }, /the model for .* is a name/],
    [[key], /substitutions maps a flow model to an agent/],
  ];
  for (const [substitutions, error] of refused) {
    const res = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"], substitutions });
    assert.deepEqual([JSON.stringify(substitutions), res.status], [JSON.stringify(substitutions), 400]);
    assert.match(res.data.error, error);
  }
  const agents = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8"));
  writeFileSync(join(s.data, "agents.json"), JSON.stringify({ ...agents, gone: { command: [join(s.dir, "no-such-agent")] } }));
  const unusable = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake", "gone"], substitutions: { [key]: "gone" } });
  assert.equal(unusable.status, 400);
  assert.match(unusable.data.error, /maps to gone, which cannot run here: .*no-such-agent does not exist/);
  const named = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "fake", substitutions: { [key]: "fake" } });
  assert.equal(named.status, 400);
  assert.match(named.data.error, /with agent, every step runs on it/);
  assert.deepEqual(JSON.parse(readFileSync(substitutionsFile(s.data), "utf8")), { "claudeAgent/kept": "claude" }, "no refused answer was saved");

  const { status, data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"], substitutions: { [key]: "fake/m1" } });
  assert.equal(status, 200, JSON.stringify(started));
  const text = readFileSync(substitutionsFile(s.data), "utf8");
  assert.equal(text, `${JSON.stringify({ "claudeAgent/kept": "claude", [key]: "fake/m1" }, null, 2)}\n`, "the answer is added, the hand-written entry kept, the file still hand-editable");
  assert.deepEqual(readdirSync(s.data).filter((f) => f.includes(".tmp")), []);
  const first = await until(started.runId, (d) => d.run.status === "completed");
  assert.deepEqual(first.models, { [key]: { agent: "fake", model: "m1", by: "substitution" } });
  assert.deepEqual(first.steps.find((x) => x.name === "a")?.ran?.substitution, { from: key, to: "fake/m1" });

  const { status: next, data: again } = await call<{ runId: string }>("POST", "/api/flows/other/runs", { mode: "runner", agents: ["fake"] });
  assert.equal(next, 200, JSON.stringify(again));
  const second = await until(again.runId, (d) => d.run.status === "completed");
  assert.deepEqual(second.steps.find((x) => x.name === "a")?.ran?.substitution, { from: key, to: "fake/m1" }, "another flow reuses the saved answer without asking");

  const { status: over, data: third } = await call<{ runId: string }>("POST", "/api/flows/other/runs", { mode: "runner", agents: ["fake"], substitutions: { [key]: "fake/m2" } });
  assert.equal(over, 200, JSON.stringify(third));
  await until(third.runId, (d) => d.run.status === "completed");
  assert.equal(readFileSync(substitutionsFile(s.data), "utf8"), `${JSON.stringify({ "claudeAgent/kept": "claude", [key]: "fake/m2" }, null, 2)}\n`, "an answer for a saved key replaces it in place, other entries kept");
});

test("a model the agent lacks is asked, the answer is saved only once the check passes, and a saved answer that fails is asked again", async (t) => {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  const { call, until } = await serve(t, s);
  const start = (body: object = {}) => call<{ runId: string; error: string; question: Question }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake"], ...body });

  // fakeInstance/m2 runs here as written, so there is nothing to answer for it.
  const native = await start({ substitutions: { "fakeInstance/m2": "fake/m1" } });
  assert.equal(native.status, 400, JSON.stringify(native.data));
  assert.match(native.data.error, /"fakeInstance\/m2" already runs here as written/);
  assert.ok(!existsSync(substitutionsFile(s.data)));

  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify({ ...flow, model: { instanceId: "fakeInstance", model: "m9" } }));
  const asked = await start();
  assert.equal(asked.status, 409, JSON.stringify(asked.data));
  assert.deepEqual(asked.data.question.asks.map((a) => [a.key, a.steps, a.saved]), [["fakeInstance/m9", ["Do it"], undefined]]);
  assert.match(asked.data.question.asks[0].why, /^fake .*m9/);
  assert.deepEqual(readdirRuns(s.runsDir), []);

  const wrong = await start({ substitutions: { "fakeInstance/m9": "fake/m8" } });
  assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
  assert.deepEqual(wrong.data.question.asks.map((a) => a.key), ["fakeInstance/m9"]);
  assert.ok(!existsSync(substitutionsFile(s.data)), "an answer whose model the agent lacks is not saved");

  const right = await start({ substitutions: { "fakeInstance/m9": "fake/m1" } });
  assert.equal(right.status, 200, JSON.stringify(right.data));
  await until(right.data.runId, (d) => d.run.status === "completed");
  assert.deepEqual(JSON.parse(readFileSync(substitutionsFile(s.data), "utf8")), { "fakeInstance/m9": "fake/m1" });

  // A hand edit to a model the agent lacks is asked again with the saved value, so the dialog can fix it.
  writeFileSync(substitutionsFile(s.data), JSON.stringify({ "fakeInstance/m9": "fake/m8" }));
  const stale = await start();
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  assert.deepEqual(stale.data.question.asks.map((a) => [a.key, a.saved]), [["fakeInstance/m9", "fake/m8"]]);
  assert.match(stale.data.question.asks[0].why, /^\S+substitutions\.json maps it to fake\/m8, but fake does not offer model m8/);

  writeFileSync(substitutionsFile(s.data), "{");
  const broken = await start({ substitutions: { "fakeInstance/m9": "fake/m1" } });
  assert.equal(broken.status, 400);
  assert.match(broken.data.error, /substitutions\.json: .*; it holds an object such as/);
  assert.equal(readFileSync(substitutionsFile(s.data), "utf8"), "{");
});

test("an agent whose session fails to open is a plain error with its cause, never a substitution question", async (t) => {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify({ ...flow, model: { instanceId: "crash", model: "m1" } }));
  const agents = JSON.parse(readFileSync(join(s.data, "agents.json"), "utf8"));
  writeFileSync(join(s.data, "agents.json"), JSON.stringify({ ...agents, crash: { command: [process.execPath, "-e", "console.error('login expired'); process.exit(1)"] } }));
  const { call } = await serve(t, s);
  const res = await call<{ error: string; question?: Question }>("POST", "/api/flows/one/runs", { mode: "runner", agents: ["fake", "crash"] });
  assert.equal(res.status, 400, JSON.stringify(res.data));
  assert.equal(res.data.question, undefined);
  assert.match(res.data.error, /checking crash before the run: .*login expired/);
  assert.ok(!existsSync(substitutionsFile(s.data)));
  assert.deepEqual(readdirRuns(s.runsDir), []);
});

test("runner notes name a skill the step's agent lacks, read from the server's skill home only", async (t) => {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify({ ...flow, nodes: flow.nodes.map((n: any) => (n.id === "a" ? { ...n, prompt: "Use the pr-body skill." } : n)) }));
  const userHome = join(s.dir, "home");
  mkdirSync(join(userHome, ".claude", "skills", "pr-body"), { recursive: true });
  writeFileSync(join(userHome, ".claude", "skills", "pr-body", "SKILL.md"), "# pr-body\n");
  const post = await notesServer(t, s, userHome);
  const notes = await post({});
  assert.deepEqual(notes.notes.map((n) => n.code), ["skill_missing"]);
  assert.match(notes.notes[0].message, /names the pr-body skill, which claude \(~\/\.claude\/skills\) has but fake does not/);
  assert.deepEqual((await post({ agent: "claude" })).notes, []);
});

test("Start notes carry check's flow warnings: a template that never renders, an ignored subflow key (#375, #376)", async (t) => {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify({ ...flow, nodes: flow.nodes.map((n: any) => (n.id === "a" ? { ...n, prompt: "Read {{nodes['x'].message}}." } : n)) }));
  const post = await notesServer(t, s, join(s.dir, "home"));
  for (const body of [{}, { mode: "t3" }, { agent: "no-such-agent" }]) {
    const notes = (await post(body)).notes;
    assert.deepEqual(notes.map((n) => [n.code, n.path]), [["unrendered_template", "nodes[0].prompt"]], JSON.stringify(body));
    assert.match(notes[0].message, /has \{\{nodes\['x'\]\.message\}\} in its prompt, which Flows leaves as written/);
  }
});

/**
 * A server whose plugin CLIs answer nothing (so detection reads the folders only), once `gate` resolves, and a poster
 * for flow one's Start notes; `calls` counts the CLI runs and `port` is the server's.
 */
async function notesServer(t: test.TestContext, s: ReturnType<typeof setup>, userHome: string, gate: Promise<unknown> = Promise.resolve()) {
  const calls: string[] = [];
  const skillsCli = async (cmd: string, args: string[]) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    await gate;
    return undefined;
  };
  const server = startServer({ home: openHome(s.data), port: 0, workflowsDir: null, t3Cli: null, notify: () => {}, userHome, token: "test-token", skillsCli });
  await once(server, "listening");
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  return Object.assign(
    async (body: object) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/flows/one/runner-notes`, { method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify(body) });
      return (await res.json()) as { notes: { code: string; path: string; message: string }[] };
    },
    { calls, port },
  );
}

/** Flow one's step `a` declares and names the grilling skill, which only claude has (in its skill folder). */
function grillingSetup(t: test.TestContext) {
  const s = setup(t);
  const flow = JSON.parse(readFileSync(join(s.data, "flows", "one.flow.json"), "utf8"));
  // The prompt names the skill too, so the decision-9 note would repeat the declared one; it is left out.
  writeFileSync(join(s.data, "flows", "one.flow.json"), JSON.stringify({ ...flow, nodes: flow.nodes.map((n: any) => (n.id === "a" ? { ...n, skills: ["grilling"], prompt: "Use the grilling skill." } : n)) }));
  const userHome = join(s.dir, "home");
  mkdirSync(join(userHome, ".claude", "skills", "grilling"), { recursive: true });
  writeFileSync(join(userHome, ".claude", "skills", "grilling", "SKILL.md"), "# grilling\n");
  return { s, userHome };
}

const DECLARED_NOTE = /relies on the grilling skill, which fake does not have installed\. Install it with: npx skills@latest add mattpocock\/skills -a fake The step still runs without it and follows its built-in steps\./;

test("Start notes name each declared skill a step's agent lacks, on the runner and on T3, once per step (#45)", async (t) => {
  const { s, userHome } = grillingSetup(t);
  const post = await notesServer(t, s, userHome);
  const runner = await post({});
  assert.deepEqual(runner.notes.map((n) => n.code), ["skill_not_installed"]);
  assert.match(runner.notes[0].message, DECLARED_NOTE);
  const onT3 = await post({ mode: "t3", agent: "claude" });
  assert.deepEqual(onT3.notes.map((n) => n.code), ["skill_not_installed"], "T3 runs the model as written, so a picked agent is ignored");
  assert.match(onT3.notes[0].message, DECLARED_NOTE);
  assert.deepEqual((await post({ agent: "claude" })).notes, [], "claude has it in its skill folder");
});

test("Start notes detect skills without blocking the server, and requests for the same notes share one detection (#45)", async (t) => {
  const { s, userHome } = grillingSetup(t);
  let open!: () => void;
  const gate = new Promise<void>((done) => (open = done));
  const post = await notesServer(t, s, userHome, gate);
  const first = post({});
  const second = post({});
  // While the plugin CLIs hang, the server still answers other requests.
  for (let i = 0; i < 100 && post.calls.length < 2; i++) await wait(10);
  const flows = await fetch(`http://127.0.0.1:${post.port}/api/flows`, { headers: { authorization: "Bearer test-token" } });
  assert.equal(flows.status, 200);
  open();
  const [a, b] = await Promise.all([first, second]);
  assert.match(a.notes[0].message, DECLARED_NOTE);
  assert.deepEqual(a, b);
  assert.deepEqual(post.calls.filter((c) => c.includes("plugin list")).sort(), ["claude plugin list --json", "copilot plugin list --json"], "each plugin list read once for both requests");
  await post({});
  assert.equal(post.calls.filter((c) => c.includes("plugin list")).length, 2, "a third request within SKILLS_TTL_MS reuses the detection");
});

test("Start notes show none, and log why, when skill detection fails (#45)", async (t) => {
  const { s, userHome } = grillingSetup(t);
  const logged = t.mock.method(console, "error", () => {});
  const failed = Promise.reject(new Error("plugin folder vanished"));
  failed.catch(() => {});
  const post = await notesServer(t, s, userHome, failed);
  assert.deepEqual((await post({})).notes, []);
  // The server may log other lines first (on Linux, the notifier app it builds), so look through every one.
  const lines = logged.mock.calls.map((c) => String(c.arguments[0]));
  assert.ok(lines.some((l) => /^Start notes for one: could not read the agents' skills: plugin folder vanished$/.test(l)), lines.join("\n"));
});

test("Start notes for another project reuse the plugin lists read for the last one (#45)", async (t) => {
  const { s, userHome } = grillingSetup(t);
  const post = await notesServer(t, s, userHome);
  for (const project of [join(s.dir, "p1"), join(s.dir, "p2"), join(s.dir, "p3")]) {
    const projectSkill = join(project, ".claude", "skills", "grilling");
    mkdirSync(projectSkill, { recursive: true });
    writeFileSync(join(projectSkill, "SKILL.md"), "# grilling\n");
    assert.match((await post({ project })).notes[0].message, DECLARED_NOTE);
  }
  assert.deepEqual(post.calls.filter((c) => c.includes("plugin list")).sort(), ["claude plugin list --json", "copilot plugin list --json"], "each plugin list read once across projects");
});

test("a runner run's total is kept once it ends, read again when a resume changes its record, and leaves out a turn in flight (#381)", async (t) => {
  const runsDir = mkdtempSync(join(tmpdir(), "flows-run-cost-"));
  t.after(() => rmSync(runsDir, { recursive: true, force: true }));
  const dir = join(runsDir, "c1");
  mkdirSync(join(dir, "steps"), { recursive: true });
  writeFileSync(join(dir, "start.json"), JSON.stringify({ flowId: "one", agents: { fake: {} }, models: { default: { agent: "fake" } } }));
  const at = "2026-12-12T10:00:00.000Z";
  const record = (status: string, endedAt: string | null, total: number, stepStatus = "completed") =>
    writeFileSync(
      join(dir, "run.json"),
      JSON.stringify({
        run: { runId: "c1", workflow: "flow-one", version: 1, title: "One", status, detail: null, result: null, parentRunId: null, parentStep: null, startedAt: at, updatedAt: at, endedAt },
        steps: [
          { name: "a", kind: "agent", status: stepStatus, attempts: 1, detail: null, threadId: "s1", result: null, startedAt: at, endedAt, usage: { inputTokens: total, outputTokens: 0, totalTokens: total } },
          // No transcript to count its turns: unknown (0), so the heavy rule leaves it out.
          { name: "b", kind: "agent", status: "completed", attempts: 1, detail: null, threadId: "s2", result: null, startedAt: at, endedAt: at, usage: { inputTokens: 9_000_000, outputTokens: 0, totalTokens: 9_000_000 } },
        ],
      }),
    );
  const prompts = (n: number) => writeFileSync(join(dir, "steps", "a.jsonl"), Array.from({ length: n }, () => JSON.stringify({ at, kind: "prompt", text: "go" }) + "\n").join(""));
  const runner = agentRuns(runsDir);
  const costOf = async () => (await runner.costs!(["c1"], { turns: true })).get("c1")!.filter((s) => s.step === "a").map((s) => [s.totalTokens, s.turns]);

  record("stopped", at, 100);
  prompts(2);
  assert.deepEqual(await costOf(), [[100, 2]]);
  // Kept: a later prompt line alone doesn't change an ended run's total.
  prompts(5);
  assert.deepEqual(await costOf(), [[100, 2]]);
  // A resume rewrites run.json: the total is read again, and the running step's last prompt is a turn in flight.
  await wait(20);
  record("running", null, 300, "running");
  assert.deepEqual(await costOf(), [[300, 4]]);
  const steps = (await runner.costs!(["c1"], { turns: true })).get("c1")!;
  assert.deepEqual(steps.find((s) => s.step === "b")?.turns, 0);
  assert.deepEqual(runCost(steps)?.heavy, []);
});

test("a run folder removed while the run list is read gets no total, and the list still answers with the others (#381)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-run-gone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(dir, "data");
  const runsDir = join(data, "runs");
  const at = "2026-12-12T10:00:00.000Z";
  for (const runId of ["kept", "gone"]) {
    mkdirSync(join(runsDir, runId, "steps"), { recursive: true });
    writeFileSync(join(runsDir, runId, "start.json"), JSON.stringify({ flowId: "one", agents: { fake: {} }, models: { default: { agent: "fake" } } }));
    writeFileSync(
      join(runsDir, runId, "run.json"),
      JSON.stringify({
        run: { runId, workflow: "flow-one", version: 1, title: "One", status: "completed", detail: null, result: null, parentRunId: null, parentStep: null, startedAt: at, updatedAt: at, endedAt: at },
        steps: [{ name: "a", kind: "agent", status: "completed", attempts: 1, detail: null, threadId: "s1", result: null, startedAt: at, endedAt: at, usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } }],
      }),
    );
  }
  const runner = agentRuns(runsDir);
  // The folder goes once the list has named it, before its total is read.
  const vanishing = { ...runner, list: async () => {
    const listed = await runner.list();
    rmSync(join(runsDir, "gone"), { recursive: true, force: true });
    return listed;
  } };
  const server = startServer({ home: openHome(data), token: "test-token", port: 0, workflowsDir: null, t3Cli: null, runAdapters: [vanishing], notify: () => {} });
  await once(server, "listening");
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/runs`, { headers: { authorization: "Bearer test-token" } });
  assert.equal(res.status, 200);
  const listed = (await res.json()) as { runId: string; cost: RunCost | null }[];
  // The removed run has no total, whether or not the list still names it.
  assert.deepEqual(listed.filter((r) => r.runId === "kept" || r.cost).map((r) => [r.runId, r.cost?.totalTokens]), [["kept", 6]]);
});
