import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome } from "../src/home.ts";
import { hashesOf, trustNeeded, trustProject } from "../src/trust.ts";

const flow = (id: string, nodes: unknown[]) => ({ format: "agentflows/v1", id, name: id, version: 1, inputs: [], start: [(nodes[0] as { id: string }).id], nodes: [...nodes, { id: "done", kind: "end", name: "Done" }], edges: [] });

test("a personal flow that reaches a project subflow needs the project's trust; a built-in flow does not (#165)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, ".agentflows", "flows"), { recursive: true });
  writeFileSync(join(root, ".agentflows", "flows", "child.flow.json"), JSON.stringify(flow("child", [{ id: "go", kind: "command", name: "Go", command: "true" }])));
  const home = openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));
  writeFileSync(join(home.flowsDir, "parent.flow.json"), JSON.stringify(flow("parent", [{ id: "sub", kind: "subflow", name: "Sub", flow: "child" }])));
  const lib = loadLibrary(flowLayers(home, root));
  const ask = trustNeeded(home, root, lib, "parent");
  assert.deepEqual(ask?.changed, ["flows/child.flow.json"]);
  assert.equal(trustNeeded(home, root, lib, "live-smoke"), null);
  trustProject(home, root, hashesOf(ask!));
  assert.equal(trustNeeded(home, root, lib, "parent"), null);
});
