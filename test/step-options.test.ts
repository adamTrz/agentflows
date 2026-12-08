import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import type { AgentNode, Flow } from "../src/model/flow.ts";
import { validateFlow } from "../src/model/validate.ts";
import { startServer } from "../src/server/server.ts";
import { committedBaseRef, continuedFrom, runtimeModeDefault, runtimeModePatch, workspaceDefault, workspacePatch, worktreePatch } from "../web/src/step-options.ts";

const repo = new URL("..", import.meta.url).pathname;
const agent = (id: string, more: Partial<AgentNode> = {}): AgentNode => ({ id, name: id.toUpperCase(), kind: "agent", prompt: "p", exits: [{ id: "done", name: "Done" }], ...more });

test("an unset runtime mode shows the mode the runner will use and where it comes from", () => {
  assert.equal(runtimeModeDefault({ runtimeMode: "approval-required", runtimeModeSet: false }), "Default (approval-required, built in)");
  assert.equal(runtimeModeDefault({ runtimeMode: "auto", runtimeModeSet: true }), "Default (auto, from config.json)");
  assert.equal(runtimeModeDefault({ runtimeMode: null, runtimeModeSet: true }), "Default (config.json names an unknown mode)");
  assert.equal(runtimeModeDefault(null), "Default (approval-required unless config.json names another)");
});

test("the runtime mode select sets one of the four modes or clears it", () => {
  assert.deepEqual(runtimeModePatch("full-access"), { runtimeMode: "full-access" });
  assert.deepEqual(runtimeModePatch(""), { runtimeMode: undefined });
  assert.deepEqual(runtimeModePatch("yolo"), { runtimeMode: undefined });
});

test("an unset workspace shows where the step works: the run's worktree first, then the project folder", () => {
  assert.equal(workspaceDefault({ worktree: true }), "Default (the run's worktree)");
  assert.equal(workspaceDefault({}), "Default (the project folder, unless a flow calling this one runs in a worktree)");
});

test("the workspace select sets root, a worktree from main, or clears it; a typed base survives", () => {
  assert.deepEqual(workspacePatch("root", undefined), { workspace: { type: "root" } });
  assert.deepEqual(workspacePatch("worktree", { type: "root" }), { workspace: { type: "worktree", baseRef: "main" } });
  const typed = { type: "worktree" as const, baseRef: "release", startFromOrigin: true };
  assert.deepEqual(workspacePatch("worktree", typed), { workspace: typed });
  assert.deepEqual(workspacePatch("", typed), { workspace: undefined });
});

test("worktree edits change one field and drop startFromOrigin when it is off", () => {
  const ws = { type: "worktree" as const, baseRef: "main" };
  assert.deepEqual(worktreePatch(ws, { startFromOrigin: true }), { workspace: { type: "worktree", baseRef: "main", startFromOrigin: true } });
  assert.deepEqual(worktreePatch({ ...ws, startFromOrigin: true }, { startFromOrigin: false }), { workspace: ws });
  assert.deepEqual(worktreePatch(ws, { baseRef: "dev" }), { workspace: { type: "worktree", baseRef: "dev" } });
});

test("a worktree base saves without stray spaces, and an empty one goes back to main", () => {
  assert.equal(committedBaseRef(" dev "), "dev");
  assert.equal(committedBaseRef("release"), "release");
  assert.equal(committedBaseRef("   "), "main");
  assert.equal(committedBaseRef(""), "main");
});

test("a step continuing another step's thread keeps that step's options; continuing itself doesn't", () => {
  const flow = { nodes: [agent("a"), agent("b", { continueThreadOf: "a" }), agent("c", { continueThreadOf: "c" })] } as Flow;
  assert.equal(continuedFrom(flow.nodes[1] as AgentNode, flow), "A");
  assert.equal(continuedFrom(flow.nodes[2] as AgentNode, flow), undefined);
  assert.equal(continuedFrom(flow.nodes[0] as AgentNode, flow), undefined);
});

test("runtime mode and workspace set in the inspector save to the flow file, and clearing them removes them", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flows-root-"));
  cpSync(join(repo, "flows"), join(root, "flows"), { recursive: true });
  const server = startServer({ home: openHome(root), port: 0, workflowsDir: null, t3Cli: null, notify: () => {}, token: "test-token" });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const save = async (flow: Flow) => {
    const res = await fetch(`${base}/api/flows/${flow.id}?to=personal`, { method: "PUT", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify(flow) });
    const data = (await res.json()) as { file: string; error?: string };
    assert.equal(res.status, 200, data.error);
    return JSON.parse(readFileSync(data.file, "utf8")) as Flow;
  };
  const original = JSON.parse(readFileSync(join(repo, "flows", "investigate-and-decide.flow.json"), "utf8")) as Flow;
  const id = original.nodes.find((n) => n.kind === "agent" && !n.continueThreadOf)!.id;
  // The same merge the inspector's update() does.
  const edit = (flow: Flow, patch: Partial<AgentNode>): Flow => ({ ...flow, nodes: flow.nodes.map((n) => (n.id === id ? ({ ...n, ...patch } as AgentNode) : n)) });
  const step = (flow: Flow) => flow.nodes.find((n) => n.id === id) as AgentNode;

  let flow = edit(original, runtimeModePatch("auto-accept-edits"));
  flow = edit(flow, workspacePatch("worktree", undefined));
  flow = edit(flow, worktreePatch(step(flow).workspace as { type: "worktree"; baseRef: string }, { baseRef: "dev", startFromOrigin: true }));
  assert.deepEqual(validateFlow(flow), []);
  const saved = step(await save(flow));
  assert.equal(saved.runtimeMode, "auto-accept-edits");
  assert.deepEqual(saved.workspace, { type: "worktree", baseRef: "dev", startFromOrigin: true });

  const cleared = step(await save(edit(edit(flow, runtimeModePatch("")), workspacePatch("", saved.workspace))));
  assert.equal("runtimeMode" in cleared, false);
  assert.equal("workspace" in cleared, false);
});
