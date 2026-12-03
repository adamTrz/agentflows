import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { RunSummary, RunView } from "../src/model/run.ts";
import { openHome } from "../src/home.ts";
import { agentRuns } from "../src/server/agent-runs.ts";
import { createRunSource, type Transcript } from "../src/server/run-source.ts";
import { producedIn, startServer } from "../src/server/server.ts";
import { simRuns } from "../src/server/sim-runs.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";
import type { Scenario } from "./fixtures/fake-acp/agent.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;
const FAKE = join(repo, "test/fixtures/fake-acp/agent.ts");
const PR = "https://github.com/adamTrz/agentflows-playground/pull/7";
const USAGE = { inputTokens: 10, outputTokens: 120, cachedReadTokens: 2000, cachedWriteTokens: 300, totalTokens: 2430 };

/** Agent step `a` on the fake agent, then a Human step `h` when `ask`. */
const flow = (project: string, ask: boolean): Flow => ({
  format: "agentflows/v1", id: "one", name: "One", version: 1, inputs: [], project, start: ["a"], model: { instanceId: "fakeInstance", model: "m2" },
  nodes: [
    { id: "a", kind: "agent", name: "Do it", prompt: "Do it.", exits: [{ id: "done", name: "Done" }] },
    ...(ask ? [{ id: "h", kind: "human" as const, name: "Check", title: "Ship it?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }] }] : []),
    { id: "end", kind: "end", name: "Shipped" },
  ],
  edges: ask ? [{ from: "a", exit: "done", to: "h" }, { from: "h", exit: "yes", to: "end" }, { from: "h", exit: "no", to: "end" }] : [{ from: "a", exit: "done", to: "end" }],
});

/** A data folder with flow `one` and agent `fake` in agents.json, a fake ACP agent that submits a result naming a PR. */
function setup(t: test.TestContext, ask = false) {
  const dir = mkdtempSync(join(tmpdir(), "flows-agent-runs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(dir, "data");
  const project = join(dir, "project");
  mkdirSync(join(data, "flows"), { recursive: true });
  mkdirSync(project);
  const scenario = join(dir, "scenario.json");
  const turn = { say: "Opened the PR.", submit: [{ exit: "done", message: `Done.\nProduced: ${PR}` }], usage: USAGE, cost: 0.012 };
  writeFileSync(scenario, JSON.stringify({ models: ["m1", "m2"], sessions: [{ name: "pr", turns: [turn] }] } satisfies Scenario));
  writeFileSync(join(data, "flows", "one.flow.json"), JSON.stringify(flow(project, ask)));
  writeFileSync(join(data, "agents.json"), JSON.stringify({ fake: { command: [process.execPath, FAKE, scenario], aliases: ["fakeInstance"] } }));
  return { dir, data, runsDir: join(data, "runs") };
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
    agents: [{ step: "a", agent: "fake", model: "m2", turns: 1, counted: 1, inputTokens: 10, outputTokens: 120, cost: { amount: 0.012, currency: "USD" } }],
  });
});

/** Starts the server on its own adapters over the data folder, with no T3. */
async function serve(t: test.TestContext, data: string) {
  const server = startServer({ home: openHome(data), port: 0, workflowsDir: null, t3Cli: null, notify: () => {} });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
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
  return { call, until };
}

test("the server starts a run on a named agent, lists it tagged, answers its question and serves its transcript and usage", async (t) => {
  const s = setup(t, true);
  const { call, until } = await serve(t, s.data);
  const bad = await call<{ error: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "nobody" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /--agent nobody is not in the agent config \(claude, copilot, fake\)/);

  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner", agent: "fake", model: "m2" });
  const waiting = await until(started.runId, (d) => d.run.status === "waiting");
  assert.deepEqual([waiting.source, waiting.engine, waiting.agents], ["runner", "runner", ["fake"]]);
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
    [[started.runId, "runner", [["fake", "m2", 10, 120, 0.012, null]]]],
  );
});

test("the server cancels a run on real agents with the reason given", async (t) => {
  const s = setup(t, true);
  const { call, until } = await serve(t, s.data);
  const { data: started } = await call<{ runId: string }>("POST", "/api/flows/one/runs", { mode: "runner" });
  await until(started.runId, (d) => d.run.status === "waiting");
  assert.equal((await call("POST", `/api/runs/${started.runId}/cancel`, { reason: "Wrong ticket." })).status, 200);
  const cancelled = await until(started.runId, (d) => d.run.status === "cancelled");
  assert.equal(cancelled.run.detail, "Wrong ticket.");
  assert.equal((await call("POST", `/api/runs/${started.runId}/cancel`, { reason: "Again." })).status, 409);
});
