// Deleting a flow from the flow list and the editor (#393): serve's check and delete routes, each against its own temp
// data folder (and temp project), never a real one.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import type { AdapterDetail } from "../src/runs/run-source.ts";
import { openHome, packageDir, type Home } from "../src/home.ts";
import { deleteCheck, type DeleteCheck } from "../src/save-flow.ts";
import { startServer } from "../src/server/server.ts";
import type { FlowLibrary } from "../web/src/api.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));

const flow = (id: string, nodes: Flow["nodes"] = []): Flow => ({ format: "agentflows/v1", id, name: `The ${id} flow`, version: 1, inputs: [], project: "/p", start: nodes.map((n) => n.id).slice(0, 1), nodes, edges: [] });
/** A flow whose one node calls `child` as a subflow. */
const caller = (id: string, child: string) => flow(id, [{ id: "sub", kind: "subflow", name: "Sub", flow: child } as Flow["nodes"][number]]);
const write = (dir: string, f: Flow) => {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${f.id}.flow.json`);
  writeFileSync(file, JSON.stringify(f, null, 2));
  return file;
};

/** A git repo with a committed `.agentflows/flows` folder holding `flows`. */
function project(...flows: Flow[]) {
  const dir = temp("repo");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, ".agentflows", "flows"), { recursive: true });
  for (const f of flows) write(join(dir, ".agentflows", "flows"), f);
  return dir;
}

async function serve(t: test.TestContext, o: { personal?: Flow[]; runs?: AdapterDetail[]; projectFlag?: string } = {}) {
  const home = openHome(join(temp("home"), "data"));
  for (const f of o.personal ?? []) write(home.flowsDir, f);
  const server = startServer({ home, workflowsDir: null, t3Cli: null, runAdapters: [memoryRuns("sim", o.runs ?? []).adapter], notify: () => {}, port: 0, token: "test-token", projectFlag: o.projectFlag });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, opts: { token?: string | null; body?: unknown } = {}) => {
    const token = opts.token === undefined ? "test-token" : opts.token;
    const res = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: method === "GET" ? undefined : JSON.stringify(opts.body ?? {}) });
    return { status: res.status, data: (await res.json()) as T & { error?: string } };
  };
  const listed = async () => (await call<FlowLibrary>("GET", "/api/flows")).data;
  return { call, home, listed };
}

test("deleting a personal flow removes its file, and the flow list no longer has it", async (t) => {
  const { call, home, listed } = await serve(t, { personal: [flow("scratch")] });
  const file = join(home.flowsDir, "scratch.flow.json");
  const check = await call<DeleteCheck>("GET", "/api/flows/scratch/delete-check");
  assert.equal(check.status, 200);
  assert.deepEqual(check.data, { id: "scratch", name: "The scratch flow", source: "personal", file, action: "delete", usedBy: [], openRuns: [] });
  assert.ok(existsSync(file), "the check deletes nothing");

  const deleted = await call<DeleteCheck>("DELETE", "/api/flows/scratch");
  assert.deepEqual([deleted.status, deleted.data.file], [200, file]);
  assert.equal(existsSync(file), false);
  assert.equal((await listed()).sources.scratch, undefined);
});

test("deleting a project flow removes its file from the project's .agentflows/flows", async (t) => {
  const repo = project(flow("throwaway"));
  const { call, listed } = await serve(t, { projectFlag: repo });
  const file = join(repo, ".agentflows", "flows", "throwaway.flow.json");
  assert.equal((await listed()).sources.throwaway, "project");
  const check = await call<DeleteCheck>("GET", "/api/flows/throwaway/delete-check");
  assert.deepEqual([check.data.source, check.data.file, check.data.action], ["project", file, "delete"]);
  assert.equal((await call("DELETE", "/api/flows/throwaway")).status, 200);
  assert.equal(existsSync(file), false);
  assert.equal((await listed()).sources.throwaway, undefined);
});

test("a built-in flow can't be deleted: the check and the delete refuse it, and its file stays", async (t) => {
  const { call, listed } = await serve(t);
  assert.equal((await listed()).sources["investigate-and-decide"], "built-in");
  for (const [method, path] of [["GET", "/api/flows/investigate-and-decide/delete-check"], ["DELETE", "/api/flows/investigate-and-decide"]]) {
    const res = await call(method, path);
    assert.equal(res.status, 409, `${method} ${path}`);
    assert.match(res.data.error!, /built-in flow; it ships with agentflows and can't be deleted/);
  }
  assert.ok(existsSync(join(packageDir, "flows", "investigate-and-decide.flow.json")));
});

test("a personal copy of a built-in flow goes back to the built-in: only the copy is removed", async (t) => {
  const copy = { ...flow("investigate-and-decide"), name: "My investigate" };
  const { call, home, listed } = await serve(t, { personal: [copy] });
  const file = join(home.flowsDir, "investigate-and-decide.flow.json");
  const before = await listed();
  assert.deepEqual([before.sources["investigate-and-decide"], before.overridesBuiltIn], ["personal", ["investigate-and-decide"]]);
  const check = await call<DeleteCheck>("GET", "/api/flows/investigate-and-decide/delete-check");
  assert.deepEqual([check.data.action, check.data.file, check.data.usedBy], ["revert", file, []]);

  assert.equal((await call("DELETE", "/api/flows/investigate-and-decide")).status, 200);
  assert.equal(existsSync(file), false);
  const after = await listed();
  assert.deepEqual([after.sources["investigate-and-decide"], after.overridesBuiltIn], ["built-in", []]);
  assert.notEqual(after.flows.find((f) => f.id === "investigate-and-decide")?.name, "My investigate");
  assert.ok(existsSync(join(packageDir, "flows", "investigate-and-decide.flow.json")));
});

test("the delete is refused while an open run uses the flow, and a run that ended holds nothing", async (t) => {
  const runs = [
    memoryRun({ runId: "open-1", workflow: "flow-scratch", title: "Fix the login", status: "paused" }),
    memoryRun({ runId: "done-1", workflow: "flow-scratch", title: "Old one", status: "completed" }),
  ];
  const { call, home } = await serve(t, { personal: [flow("scratch")], runs });
  const check = await call<DeleteCheck>("GET", "/api/flows/scratch/delete-check");
  assert.deepEqual(check.data.openRuns, [{ runId: "open-1", flowId: "scratch", title: "Fix the login" }]);
  const refused = await call("DELETE", "/api/flows/scratch");
  assert.equal(refused.status, 409);
  assert.match(refused.data.error!, /The scratch flow is used by an open run: "Fix the login" \(open-1\)\. Wait for it to end, or cancel it/);
  assert.ok(existsSync(join(home.flowsDir, "scratch.flow.json")));
});

test("an open run of a flow that calls this one as a subflow holds the delete too, and a go-back to the built-in too", async (t) => {
  const runs = [memoryRun({ runId: "parent-1", workflow: "flow-outer", title: "Outer run", status: "waiting" })];
  const { call, home } = await serve(t, { personal: [flow("inner"), caller("middle", "inner"), caller("outer", "middle"), { ...flow("investigate-and-decide") }, caller("outer2", "investigate-and-decide")], runs: [...runs, memoryRun({ runId: "parent-2", workflow: "flow-outer2", title: "Outer two", status: "running" })] });
  const refused = await call("DELETE", "/api/flows/inner");
  assert.equal(refused.status, 409);
  assert.match(refused.data.error!, /"Outer run" \(parent-1\)/);
  assert.ok(existsSync(join(home.flowsDir, "inner.flow.json")));

  const revert = await call("DELETE", "/api/flows/investigate-and-decide");
  assert.equal(revert.status, 409);
  assert.match(revert.data.error!, /"Outer two" \(parent-2\)/);
  assert.ok(existsSync(join(home.flowsDir, "investigate-and-decide.flow.json")));
});

test("the check names the flows that use this one as a subflow, and the delete still goes ahead once confirmed", async (t) => {
  const { call, home } = await serve(t, { personal: [flow("inner"), caller("outer", "inner"), flow("other")] });
  const check = await call<DeleteCheck>("GET", "/api/flows/inner/delete-check");
  assert.deepEqual(check.data.usedBy, [{ id: "outer", name: "The outer flow" }]);
  assert.deepEqual((await call<DeleteCheck>("GET", "/api/flows/other/delete-check")).data.usedBy, []);
  assert.equal((await call("DELETE", "/api/flows/inner")).status, 200);
  assert.equal(existsSync(join(home.flowsDir, "inner.flow.json")), false);
  assert.ok(existsSync(join(home.flowsDir, "outer.flow.json")), "only the deleted flow's file goes");
});

test("the delete needs serve's API token, like every other change", async (t) => {
  const { call, home } = await serve(t, { personal: [flow("scratch")] });
  for (const token of [null, "not-the-token"]) {
    const res = await call("DELETE", "/api/flows/scratch", { token });
    assert.equal(res.status, 401, `token ${token}`);
  }
  assert.ok(existsSync(join(home.flowsDir, "scratch.flow.json")));
});

test("an id that isn't a plain flow id reaches no file: the route doesn't match it, and the check refuses it", async (t) => {
  const outside = temp("outside");
  const victim = write(outside, flow("victim"));
  const { call, home } = await serve(t, { personal: [flow("scratch")] });
  for (const path of ["/api/flows/..%2F..%2Fvictim", "/api/flows/../victim", "/api/flows/Scratch", "/api/flows/scratch.flow.json"]) {
    const res = await call("DELETE", path);
    assert.equal(res.status, 404, path);
  }
  assert.ok(existsSync(victim));
  assert.ok(existsSync(join(home.flowsDir, "scratch.flow.json")));
  for (const id of ["../victim", `..${"/"}..${"/"}${outside}/victim`, "a/b", ""]) assert.throws(() => deleteCheck(home as Home, id, null, []), (e: Error & { status?: number }) => e.status === 400, id);
});

test("an unknown flow id is a 404", async (t) => {
  const { call } = await serve(t);
  assert.equal((await call("DELETE", "/api/flows/no-such-flow")).status, 404);
  assert.equal((await call("GET", "/api/flows/no-such-flow/delete-check")).status, 404);
});

test("saving a built-in flow as your own says it is now a copy of the built-in, so its delete goes back to it", async (t) => {
  const { call, home, listed } = await serve(t);
  const builtIn = (await listed()).flows.find((f) => f.id === "investigate-and-decide")!;
  const saved = await call<{ source: string; overridesBuiltIn: boolean }>("PUT", "/api/flows/investigate-and-decide?to=personal", { body: { ...builtIn, name: "Mine" } });
  assert.deepEqual([saved.status, saved.data.source, saved.data.overridesBuiltIn], [200, "personal", true]);
  assert.equal((await call<DeleteCheck>("GET", "/api/flows/investigate-and-decide/delete-check")).data.action, "revert");
  assert.deepEqual((await listed()).overridesBuiltIn, ["investigate-and-decide"]);
  const own = await call<{ overridesBuiltIn: boolean }>("PUT", "/api/flows/scratch?to=personal&new=1", { body: flow("scratch") });
  assert.deepEqual([own.status, own.data.overridesBuiltIn], [200, false]);
  assert.ok(existsSync(join(home.flowsDir, "scratch.flow.json")));
});
