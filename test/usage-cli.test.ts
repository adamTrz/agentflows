// `agentflows usage --json` (#430): the Usage page's history, read from the running server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import type { UsageRun } from "../src/runs/run-source.ts";
import { startServer } from "../src/server/server.ts";
import { memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;

const step = (runId: string, agent: string, inputTokens: number, amount: number | null) => ({
  runId,
  step: "a",
  agent,
  model: `${agent}-model`,
  ms: 1000,
  turns: 1,
  counted: 1,
  inputTokens,
  outputTokens: 1,
  cost: amount === null ? null : { amount, currency: "USD" },
  context: null,
  window: null,
});
const usageRun = (runId: string, startedAt: string, project: string, agents: UsageRun["agents"]): UsageRun => ({ runId, workflow: "flow-one", status: "completed", startedAt, endedAt: startedAt, input: { project }, agents });

async function serve(t: test.TestContext, runs: UsageRun[]) {
  const dir = mkdtempSync(join(tmpdir(), "flows-usage-cli-"));
  const { adapter } = memoryRuns("runner", []);
  adapter.usage = async () => runs;
  const server = startServer({ home: openHome(dir), port: 0, workflowsDir: null, t3Cli: null, runAdapters: [adapter], notify: () => {} });
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { dir, port: (server.address() as AddressInfo).port };
}

const cli = (dir: string, port: number, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "usage", ...args, "--root", dir, "--port", String(port)], (e, out, err) => done({ code: e ? Number(e.code ?? 1) : 0, out, err })),
  );

test("usage --json prints the history the Usage page shows: totals per bucket, by agent and by model", async (t) => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 1).toISOString();
  const old = new Date(now.getFullYear() - 1, now.getMonth(), 1, 12).toISOString();
  const { dir, port } = await serve(t, [
    usageRun("r1", today, "/work/app", [step("r1", "claude", 100, 0.5), step("r1", "codex", 40, null)]),
    usageRun("r2", today, "/work/other", [step("r2", "claude", 10, 0.25)]),
    usageRun("r3", old, "/work/app", [step("r3", "claude", 7, 1)]),
  ]);

  const { code, out } = await cli(dir, port, "--json");
  assert.equal(code, 0);
  const json = JSON.parse(out);
  assert.deepEqual(Object.keys(json), ["dataFolder", "t3", "project", "range", "unit", "from", "to", "totals", "byAgent", "byModel", "buckets"]);
  assert.deepEqual([json.dataFolder, json.t3, json.project, json.range, json.unit, json.buckets.length], [openHome(dir).dir, false, null, "30d", "day", 30]);
  assert.deepEqual(json.totals, { runs: 2, ms: 3000, inputTokens: 150, outputTokens: 3, costs: [{ amount: 0.75, currency: "USD" }], unpriced: 1, untokened: 0 });
  assert.deepEqual(Object.keys(json.byAgent).sort(), ["claude", "codex"]);
  assert.deepEqual(Object.keys(json.byModel).sort(), ["claude-model", "codex-model"]);
  const last = json.buckets.at(-1);
  assert.deepEqual([last.runIds.sort(), last.runs, last.byAgent.codex.unpriced], [["r1", "r2"], 2, 1]);

  const all = JSON.parse((await cli(dir, port, "--json", "--range", "all", "--project", "/work/app")).out);
  assert.deepEqual([all.unit, all.project, all.totals.runs, all.buckets[0].runIds, all.buckets.at(-1).runIds], ["month", "/work/app", 2, ["r3"], ["r1"]]);
  const weeks = JSON.parse((await cli(dir, port, "--json", "--by", "week")).out);
  assert.deepEqual([weeks.range, weeks.unit], ["30d", "week"]);
});

test("usage asks for --json, and passes on the server's refusal of an unknown range", async (t) => {
  const { dir, port } = await serve(t, []);
  const bare = await cli(dir, port);
  assert.notEqual(bare.code, 0);
  assert.match(bare.err, /agentflows usage prints JSON only, for now: pass --json\./);
  const bad = await cli(dir, port, "--json", "--range", "1y");
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /Unknown range "1y": use 7d, 30d, 90d, all\./);
});
