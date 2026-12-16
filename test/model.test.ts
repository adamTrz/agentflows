import assert from "node:assert/strict";
import test from "node:test";
import { agentStepModes, isLaunchStep, nodeIdOfStep, type Flow } from "../src/model/flow.ts";
import { hostLabel } from "../src/model/host.ts";
import { isActiveRun, isOpenRun, type RunStep, type RunView } from "../src/model/run.ts";
import { nodeRuns, toReactFlow, type FlowNodeData } from "../web/src/graph.ts";

test("a step name maps back to the node it ran", () => {
  assert.equal(nodeIdOfStep("digest"), "digest");
  assert.equal(nodeIdOfStep("review@1.0#2"), "review");
  assert.equal(nodeIdOfStep("fix#3"), "fix");
  // T3 journals an invoke's launch as "<step>/start"; it belongs to the subflow node.
  assert.equal(nodeIdOfStep("implement/start"), "implement");
  assert.equal(nodeIdOfStep("implement@0/start"), "implement");
});

test("run statuses group into active (moving or waiting on someone) and open (not ended)", () => {
  const all = ["running", "waiting", "paused", "completed", "stopped", "cancelled", "failed"];
  assert.deepEqual(all.filter(isActiveRun), ["running", "waiting"]);
  assert.deepEqual(all.filter(isOpenRun), ["running", "waiting", "paused"]);
});

test("an invoke's launch entry is not a visit of its subflow node", () => {
  assert.equal(isLaunchStep("implement/start"), true);
  assert.equal(isLaunchStep("implement@0/start"), true);
  assert.equal(isLaunchStep("implement"), false);
  assert.equal(isLaunchStep("review@1.0#2"), false);
  const flow = { nodes: [{ id: "implement", kind: "subflow", name: "Implement", flow: "implement-chain" }] } as Flow;
  const step = (name: string): RunStep => ({ name, kind: "step", status: "completed", attempts: 1, detail: null, threadId: null, result: null, startedAt: "", endedAt: "" });
  const detail = { steps: [step("implement/start"), step("implement")] } as RunView;
  assert.deepEqual(nodeRuns(flow, detail).get("implement")?.steps.map((s) => s.name), ["implement"]);
});

test("a block's thread word follows the run's source in the run view and the host in the editor (#104)", () => {
  const flow = { nodes: [{ id: "fix", kind: "agent", name: "Fix", prompt: "p", exits: [], continueThreadOf: "fix" }], edges: [], start: [], inputs: [] } as unknown as Flow;
  const word = (t3Cli: boolean, source?: RunView["source"]) =>
    (toReactFlow(flow, new Map(), { t3Cli, detail: source && ({ source, steps: [] } as unknown as RunView) }).nodes.find((n) => n.id === "fix")!.data as FlowNodeData).lines.find((l) => l.kind === "subtitle");
  const same = (w: string) => ({ kind: "subtitle", text: `same ${w}` });
  assert.deepEqual([word(true), word(false)], [same("thread"), same("session")], "editor: the host");
  assert.deepEqual([word(true, "runner"), word(true, "sim"), word(true, "t3"), word(false, "runner")], [same("session"), same("session"), same("thread"), same("session")], "run view: the run's source");
});

test("a permission question shows on its agent step's node, as waiting while open, and is not a visit", () => {
  assert.equal(isLaunchStep("fetch/permission-1"), false);
  assert.equal(isLaunchStep("fetch@0/permission-12"), false);
  assert.equal(isLaunchStep("fetch/start"), true);
  const flow = { nodes: [{ id: "fetch", kind: "agent", name: "Fetch" }] } as Flow;
  const step = (name: string, kind: RunStep["kind"], status: RunStep["status"]): RunStep => ({ name, kind, status, attempts: 1, detail: null, threadId: null, result: null, startedAt: "", endedAt: null });
  const at = (steps: RunStep[]) => nodeRuns(flow, { steps } as RunView).get("fetch")!;
  const open = at([step("fetch", "agent", "running"), step("fetch/permission-1", "ask", "running")]);
  assert.deepEqual([open.status, open.visits, open.steps.map((s) => s.name)], ["waiting", 1, ["fetch", "fetch/permission-1"]]);
  assert.equal(at([step("fetch", "agent", "running"), step("fetch/permission-1", "ask", "completed")]).status, "running", "answered: the agent runs on");
  assert.equal(at([step("fetch", "agent", "completed"), step("fetch/permission-1", "ask", "completed")]).status, "completed");
});

test("agentStepModes lists each agent step's mode, subflows included, and where it comes from", () => {
  const agent = (id: string, more: object = {}) => ({ id, kind: "agent" as const, name: id.toUpperCase(), prompt: "p", exits: [{ id: "done", name: "Done" }], ...more });
  const flow = (id: string, nodes: Flow["nodes"]): Flow => ({ format: "agentflows/v1", id, name: id, version: 1, inputs: [], project: "/p", start: [nodes[0].id], nodes, edges: [] });
  const child = flow("child", [agent("c")]);
  const root = flow("root", [
    agent("a"),
    agent("b", { runtimeMode: "full-access" }),
    agent("loop", { continueThreadOf: "loop", runtimeMode: "auto" }),
    agent("more", { continueThreadOf: "b" }),
    agent("most", { continueThreadOf: "more" }),
    { id: "sub", kind: "subflow", name: "Sub", flow: "child" },
    { id: "sub2", kind: "subflow", name: "Sub again", flow: "child" },
  ]);
  const library = new Map([["root", root], ["child", child]]);
  const rows = (mode?: "auto-accept-edits") => agentStepModes("root", library, mode).map((s) => [`${s.flowId}/${s.nodeId}`, s.mode, s.from]);
  assert.deepEqual(rows(), [
    ["root/a", "approval-required", "default"],
    ["root/b", "full-access", "node"],
    ["root/loop", "auto", "node"],
    ["root/more", "full-access", "continued"],
    ["root/most", "full-access", "continued"],
    ["child/c", "approval-required", "default"],
  ]);
  assert.deepEqual(rows("auto-accept-edits")[0], ["root/a", "auto-accept-edits", "default"], "config.json's default applies to steps that set none");
});

test("the settings page names a host GitHub Enterprise only when something says it is GitHub (#154)", () => {
  assert.equal(hostLabel("github.com"), "GitHub");
  assert.equal(hostLabel("acme.ghe.com"), "GitHub Enterprise (acme.ghe.com)");
  assert.equal(hostLabel("ghe.example.com", true), "GitHub Enterprise (ghe.example.com)");
  assert.equal(hostLabel("ghe.example.com", false), "ghe.example.com");
  assert.equal(hostLabel("dev.azure.com", true), "Azure DevOps");
  assert.equal(hostLabel("gitlab.com", true), "gitlab.com");
  assert.equal(hostLabel("gitlab.example.com", false), "gitlab.example.com");
});

test("a command node whose last visit exited non-zero shows failed only when the flow doesn't handle it (#401)", () => {
  const command = { id: "build", kind: "command", name: "Build", command: "exit 3" };
  const flow = (edges: Flow["edges"]) => ({ nodes: [command, { id: "fix", kind: "agent", name: "Fix", prompt: "p", exits: [] }, { id: "end", kind: "end", name: "End" }], edges }) as unknown as Flow;
  const step = (name: string, code: number): RunStep => ({ name, kind: "step", status: "completed", attempts: 1, detail: null, threadId: null, result: { code, output: "" }, startedAt: "", endedAt: "" });
  const status = (f: Flow, steps: RunStep[], run: RunView["run"]["status"]) => nodeRuns(f, { steps, run: { status: run } } as RunView).get("build")?.status;
  const unwired = flow([{ from: "build", exit: "pass", to: "end" }]);
  const fixLoop = flow([{ from: "build", exit: "pass", to: "end" }, { from: "build", exit: "fail", to: "fix" }, { from: "fix", exit: "done", to: "build" }]);
  assert.equal(status(unwired, [step("build", 3)], "stopped"), "failed", "the run stopped at an unhandled exit");
  assert.equal(status(unwired, [step("build", 3)], "completed"), "failed", "no edge leaves its fail exit");
  assert.equal(status(unwired, [step("build", 0)], "completed"), "completed", "a passing command");
  assert.equal(status(fixLoop, [step("build", 3), step("fix", 0), step("build#2", 0)], "completed"), "completed", "the fix loop handled the fail exit");
  for (const run of ["stopped", "paused", "cancelled"] as const) {
    assert.equal(status(unwired, [step("build", 3)], run), "failed", `unhandled, run ${run} at it`);
    assert.equal(status(fixLoop, [step("build", 3)], run), "failed", `fail exit handled, but the run ${run} at it before the fix ran`);
  }
  assert.equal(status(fixLoop, [step("build", 3)], "running"), "completed", "fail exit handled and the run goes on: not a problem");
  assert.equal(status(fixLoop, [step("build", 3), step("fix", 0)], "stopped"), "completed", "fail exit handled and the run stopped later, at the fix");
  assert.equal(status(unwired, [step("build", 3), step("build/attempt-2", 0)], "completed"), "completed", "a retry passed: the last attempt's exit counts");
  assert.equal(status(unwired, [step("build", 0), step("build/attempt-2", 3)], "stopped"), "failed", "the last attempt failed");
});
