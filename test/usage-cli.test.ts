// `agentflows usage --json` (#430): the Usage page's history, read from the running server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

const cli = (dir: string, port: number, ...args: string[]) => cliIn(process.cwd(), dir, port, ...args);
const cliIn = (cwd: string, dir: string, port: number, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), "usage", ...args, "--root", dir, "--port", String(port)], { cwd }, (e, out, err) => done({ code: e ? Number(e.code ?? 1) : 0, out, err })),
  );

/** Two project folders side by side, as --project must name existing ones. */
function projects() {
  // The real path: a relative --project resolves from the working folder, which the system gives as its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "flows-usage-projects-")));
  for (const name of ["app", "other"]) mkdirSync(join(parent, name));
  return { app: join(parent, "app"), other: join(parent, "other") };
}

test("usage --json prints the history the Usage page shows: totals per bucket, by agent and by model", async (t) => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 1).toISOString();
  const old = new Date(now.getFullYear() - 1, now.getMonth(), 1, 12).toISOString();
  const { app, other } = projects();
  const { dir, port } = await serve(t, [
    usageRun("r1", today, app, [step("r1", "claude", 100, 0.5), step("r1", "codex", 40, null)]),
    usageRun("r2", today, other, [step("r2", "claude", 10, 0.25)]),
    usageRun("r3", old, app, [step("r3", "claude", 7, 1)]),
  ]);

  const { code, out } = await cli(dir, port, "--json");
  assert.equal(code, 0);
  const json = JSON.parse(out);
  assert.deepEqual(Object.keys(json), ["version", "dataFolder", "t3", "project", "range", "unit", "from", "to", "totals", "byAgent", "byModel", "buckets"]);
  assert.equal(json.version, 1);
  assert.deepEqual([json.dataFolder, json.t3, json.project, json.range, json.unit, json.buckets.length], [openHome(dir).dir, false, null, "30d", "day", 30]);
  assert.deepEqual(json.totals, { runs: 2, ms: 3000, inputTokens: 150, outputTokens: 3, costs: [{ amount: 0.75, currency: "USD" }], unpriced: 1, untokened: 0 });
  assert.deepEqual(Object.keys(json.byAgent).sort(), ["claude", "codex"]);
  assert.deepEqual(Object.keys(json.byModel).sort(), ["claude-model", "codex-model"]);
  const last = json.buckets.at(-1);
  assert.deepEqual([last.runIds.sort(), last.runs, last.byAgent.codex.unpriced], [["r1", "r2"], 2, 1]);

  const all = JSON.parse((await cli(dir, port, "--json", "--range", "all", "--project", app)).out);
  assert.deepEqual([all.unit, all.project, all.totals.runs, all.buckets[0].runIds, all.buckets.at(-1).runIds], ["month", app, 2, ["r3"], ["r1"]]);
  // A relative --project resolves from the folder the command runs in, as for every other command.
  const relative = JSON.parse((await cliIn(dirname(other), dir, port, "--json", "--project", basename(other))).out);
  assert.deepEqual([relative.project, relative.totals.runs, relative.buckets.at(-1).runIds], [other, 1, ["r2"]]);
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

test("usage refuses a --project folder that doesn't exist, and says how to reach serve when it isn't running", async (t) => {
  const { dir, port } = await serve(t, []);
  const missing = await cli(dir, port, "--json", "--project", join(dir, "no-such-folder"));
  assert.equal(missing.code, 1);
  assert.match(missing.err, /The project must be an existing folder, given as an absolute path: .*no-such-folder/);
  // A port nothing listens on: one the system handed out and took back.
  const free = createServer().listen(0);
  await once(free, "listening");
  const closed = (free.address() as AddressInfo).port;
  free.close();
  const down = await cli(dir, closed, "--json");
  assert.equal(down.code, 1);
  assert.match(down.err, new RegExp(`Nothing answers on http://127\\.0\\.0\\.1:${closed}: start agentflows serve, or pass the --port it uses`));
  const noToken = await cli(mkdtempSync(join(tmpdir(), "flows-usage-empty-")), port, "--json");
  assert.equal(noToken.code, 1);
  assert.match(noToken.err, /No API token at .*server\.token\. Start agentflows serve first, and pass the --root it uses/);
});
