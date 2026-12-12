import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome, type Home } from "../src/home.ts";
import { readRun } from "../src/runner/host.ts";
import { runIdFor, StartRefused, startRun, type StartRequest } from "../src/runs/start-run.ts";
import { hashesOf, trustNeeded, trustProject } from "../src/trust.ts";

// The run-start rules `agentflows start`, `agentflows sim` and serve's run route share (#367), driven directly.

const flow = (id: string, extra: Record<string, unknown> = {}) => ({
  format: "agentflows/v1",
  id,
  name: id[0].toUpperCase() + id.slice(1),
  version: 1,
  inputs: [] as unknown[],
  start: ["c"],
  nodes: [
    { id: "c", kind: "command", name: "Echo", command: "echo hi" },
    { id: "done", kind: "end", name: "Done" },
  ],
  edges: [{ from: "c", exit: "pass", to: "done" }],
  ...extra,
});
const flows = [
  flow("needy", { inputs: [{ id: "ticket", required: true }, { id: "note" }] }),
  flow("defaulted", { inputs: [{ id: "project", required: true }, { id: "out", required: true }, { id: "verify", required: true, default: "npm test" }] }),
  flow("pr", { inputs: [{ id: "project", required: true }, { id: "pr" }] }),
  flow("child", { inputs: [{ id: "need", required: true }] }),
  {
    ...flow("parent"),
    start: ["s"],
    nodes: [
      { id: "s", kind: "subflow", name: "S", flow: "child" },
      { id: "e", kind: "end", name: "E" },
    ],
    edges: [{ from: "s", exit: "done", to: "e" }],
  },
  {
    ...flow("elsewhere"),
    project: "/tmp",
    start: ["think"],
    nodes: [
      { id: "think", kind: "agent", name: "Think", prompt: "Think.", model: { instanceId: "nobody", model: "m-1" }, exits: [{ id: "done", name: "Done" }] },
      { id: "end", kind: "end", name: "Thought" },
    ],
    edges: [{ from: "think", exit: "done", to: "end" }],
  },
];

/** A data folder with the flows above, and a project (with an origin) that holds one project flow, `ours`. */
function setup() {
  const home: Home = openHome(join(mkdtempSync(join(tmpdir(), "flows-home-")), "data"));
  for (const f of flows) writeFileSync(join(home.flowsDir, `${f.id}.flow.json`), JSON.stringify(f));
  writeFileSync(join(home.dir, "agents.json"), JSON.stringify({ claude: { command: [join(home.dir, "no-such-agent")] } }), { mode: 0o600 });
  const project = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/app.git"], { cwd: project });
  mkdirSync(join(project, ".agentflows", "flows"), { recursive: true });
  writeFileSync(join(project, ".agentflows", "flows", "ours.flow.json"), JSON.stringify(flow("ours")));
  const library = loadLibrary(flowLayers(home, project));
  return { home, project, ctx: { home, library, project } };
}
const runFolders = (home: Home) => readdirSync(home.runsDir).filter((f) => f !== "plans");

const refusal = async (req: StartRequest, ctx: ReturnType<typeof setup>["ctx"]) => {
  try {
    await startRun(req, ctx);
  } catch (e) {
    assert.ok(e instanceof StartRefused, String(e));
    return e;
  }
  assert.fail("the start was not refused");
};

type Row = { name: string; req: Omit<StartRequest, "engine">; engines?: StartRequest["engine"][]; status: number; kind: string; message: RegExp; check?: (e: StartRefused) => void };
const rows: Row[] = [
  { name: "an unknown flow", req: { flowId: "nope", input: {} }, status: 404, kind: "no-flow", message: /^No such flow\.$/ },
  {
    name: "a flow that is not ready",
    req: { flowId: "parent", input: {} },
    status: 409,
    kind: "not-ready",
    message: /^The flow is not ready to run\.$/,
    check: (e) => assert.deepEqual(e.issues?.map((i) => i.code), ["subflow_input_missing"]),
  },
  { name: "an input that is not text", req: { flowId: "needy", input: { ticket: 3 } }, status: 400, kind: "bad-input", message: /^The input "ticket" must be text, not a number\.$/ },
  { name: "an input that is not an object", req: { flowId: "needy", input: ["x"] }, status: 400, kind: "bad-input", message: /^The run's input must be an object of input ids to text values\.$/ },
  {
    name: "a missing input",
    req: { flowId: "needy", input: { note: "x", ticket: "" } },
    status: 400,
    kind: "missing-input",
    message: /^Needy needs the input "ticket"\.$/,
    check: (e) => assert.deepEqual(e.refusal.kind === "missing-input" && e.refusal.missing, ["ticket"]),
  },
  { name: "a PR from another repo", req: { flowId: "pr", input: { pr: "https://github.com/acme/other/pull/3" } }, status: 400, kind: "pr-repo", message: /^PR 3 is in other, but the project is flows-repo-/ },
  {
    name: "an untrusted project flow",
    req: { flowId: "ours", input: {} },
    status: 409,
    kind: "untrusted",
    message: /not trusted yet/,
    check: (e) => assert.deepEqual(e.trust?.files.map((f) => f.file), ["flows/ours.flow.json"]),
  },
  {
    name: "a model no agent here answers to",
    req: { flowId: "elsewhere", input: {} },
    engines: ["runner"],
    status: 409,
    kind: "needs-substitution",
    message: /^Some steps need an agent to run on here\.$/,
    check: (e) => {
      assert.deepEqual(e.question?.asks.map((a) => [a.key, a.steps]), [["nobody/m-1", ["Think"]]]);
      // The agents a step could be mapped to, each with why it can't run here (claude's command is missing).
      assert.match(e.question?.agents.find((a) => a.id === "claude")?.problem ?? "", /no-such-agent/);
    },
  },
  { name: "substitutions sent with a named agent", req: { flowId: "elsewhere", input: {}, agents: { pick: { agent: "claude" }, substitutions: {} } }, engines: ["runner"], status: 400, kind: "bad-agent", message: /^substitutions answer the question of a start without an agent/ },
  { name: "a substitution for a model the flow lacks", req: { flowId: "elsewhere", input: {}, agents: { substitutions: { "other/x": "claude" } } }, engines: ["runner"], status: 400, kind: "bad-agent", message: /^substitutions: no step of this flow uses "other\/x"\.$/ },
];

for (const row of rows)
  for (const engine of row.engines ?? (["sim", "runner"] as const))
    test(`${engine}: ${row.name} is refused (${row.kind}, ${row.status}) and starts no run (#367)`, async () => {
      const { home, ctx } = setup();
      const e = await refusal({ ...row.req, engine }, ctx);
      assert.equal(e.refusal.kind, row.kind);
      assert.equal(e.status, row.status);
      assert.match(e.message, row.message);
      row.check?.(e);
      assert.deepEqual(runFolders(home), []);
    });

test("inputs are checked before trust, so nobody is asked to trust a flow that would be refused anyway (#367)", async () => {
  const { home, project, ctx } = setup();
  writeFileSync(join(project, ".agentflows", "flows", "ours.flow.json"), JSON.stringify(flow("ours", { inputs: [{ id: "ticket", required: true }] })));
  const lib = loadLibrary(flowLayers(home, project));
  const e = await refusal({ flowId: "ours", input: {}, engine: "sim" }, { ...ctx, library: lib });
  assert.equal(e.refusal.kind, "missing-input");
  // Once trusted, the same project flow starts.
  trustProject(home, project, hashesOf(trustNeeded(home, project, lib, "ours")!));
  const started = await startRun({ flowId: "ours", input: { ticket: "t" }, engine: "sim" }, { ...ctx, library: lib });
  started.child.ref();
  await once(started.child, "exit");
  assert.equal(readRun(join(home.runsDir, started.runId))?.run.status, "completed");
});

test("a sim start fills project from the active project, out from the runs folder and required defaults, then runs (#367)", async () => {
  const { home, project, ctx } = setup();
  const started = await startRun({ flowId: "defaulted", input: { verify: "" }, engine: "sim" }, ctx);
  assert.match(started.runId, /^sim-defaulted-[a-z0-9]+$/);
  assert.deepEqual(started.input, { verify: "npm test", project, out: join(home.runsDir, "plans") });
  started.child.ref();
  await once(started.child, "exit");
  assert.equal(readRun(join(home.runsDir, started.runId))?.run.status, "completed");
  assert.ok(existsSync(join(home.runsDir, started.runId, "sim.json")));
});

test("a start reads the project's sim script for a project flow and takes a run id it is given (#367)", async () => {
  const { home, project, ctx } = setup();
  mkdirSync(join(project, ".agentflows", "sims"));
  writeFileSync(join(project, ".agentflows", "sims", "ours.sim.json"), JSON.stringify({ agents: { x: [{ exit: "done", message: "From the repo." }] } }));
  trustProject(home, project, hashesOf(trustNeeded(home, project, ctx.library, "ours")!));
  const started = await startRun({ flowId: "ours", input: {}, engine: "sim", runId: "sim-mine" }, ctx);
  assert.equal(started.runId, "sim-mine");
  started.child.ref();
  await once(started.child, "exit");
  assert.match(readFileSync(join(home.runsDir, "sim-mine", "sim.json"), "utf8"), /From the repo\./);
});

test("the run id format: sim-<flow>-… for simulated agents, run-<flow>-… for real ones (#367)", () => {
  assert.match(runIdFor("sim", "solo"), /^sim-solo-[a-z0-9]+$/);
  assert.match(runIdFor("runner", "solo"), /^run-solo-[a-z0-9]+$/);
});

test("a trusted project flow starts without asking until one of the project's files changes (#165, #367)", async () => {
  const { home, project, ctx } = setup();
  trustProject(home, project, hashesOf(trustNeeded(home, project, ctx.library, "ours")!));
  const started = await startRun({ flowId: "ours", input: {}, engine: "sim" }, ctx);
  started.child.ref();
  await once(started.child, "exit");
  writeFileSync(join(project, ".agentflows", "flows", "ours.flow.json"), JSON.stringify(flow("ours", { description: "changed" })));
  const e = await refusal({ flowId: "ours", input: {}, engine: "sim" }, { ...ctx, library: loadLibrary(flowLayers(home, project)) });
  assert.equal(e.refusal.kind, "untrusted");
  assert.deepEqual(e.trust?.changed, ["flows/ours.flow.json"]);
  assert.deepEqual(runFolders(home), [started.runId]);
});

test("the substitution question's example: an agent that can run here, else for a model no agent answers to the config's first agent (#367)", async () => {
  const { ctx } = setup();
  // Only claude, whose command is missing: nothing can run, but no agent answers to "nobody" either, so it is the example.
  const e = await refusal({ flowId: "elsewhere", input: {}, engine: "runner", agents: { limit: ["claude"] } }, ctx);
  assert.equal(e.refusal.kind === "needs-substitution" && e.refusal.example, "claude");
});
