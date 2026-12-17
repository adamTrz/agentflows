import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentEnv } from "../src/runner/agent-env.ts";
import { keepsAzureToken, scopeRunEnv } from "../src/runner/run-env.ts";

/** A git repo whose project.json holds `json`, written as is. */
const repo = (json?: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "flows-runenv-")));
  execFileSync("git", ["init", "-q", dir]);
  if (json !== undefined) {
    mkdirSync(join(dir, ".agentflows"));
    writeFileSync(join(dir, ".agentflows", "project.json"), json);
  }
  return dir;
};
const tracked = (kind: string) => repo(JSON.stringify({ tickets: { kind, url: "" }, code: { url: "" } }));

test("keepsAzureToken: only a project whose tracker is Azure Boards keeps it, read from its main checkout's project.json (#511)", () => {
  const boards = tracked("azure");
  assert.equal(keepsAzureToken({ project: boards }), true);
  mkdirSync(join(boards, "sub"));
  assert.equal(keepsAzureToken({ project: join(boards, "sub") }), true, "a folder inside the repo reads the repo's project.json");
  for (const payload of [{ project: tracked("github") }, { project: tracked("none") }, { project: repo() }, { project: repo("{ nope") }, { project: "relative/path" }, {}, null, "x"])
    assert.equal(keepsAzureToken(payload), false, JSON.stringify(payload));
});

test("scopeRunEnv: removes the token off an Azure Boards project and says so; leaves other names and an Azure run alone (#511)", () => {
  const env = { AZURE_DEVOPS_EXT_PAT: "pat", GH_TOKEN: "gh" };
  assert.equal(scopeRunEnv({ project: tracked("github") }, env), true);
  assert.deepEqual(env, { GH_TOKEN: "gh" });
  assert.equal(scopeRunEnv({ project: tracked("github") }, env), false, "nothing to remove");
  const azure = { AZURE_DEVOPS_EXT_PAT: "pat" };
  assert.equal(scopeRunEnv({ project: tracked("azure") }, azure), false);
  assert.deepEqual(azure, { AZURE_DEVOPS_EXT_PAT: "pat" });
});

test("agents: an agent on an Azure Boards project gets the token only when agents.json names it; agents.json passes it even off one (#511)", () => {
  // Azure Boards project: the runner keeps the token, but the agent allowlist still leaves it out.
  const azure = { AZURE_DEVOPS_EXT_PAT: "pat", PATH: "/bin", HOME: "/home/x" };
  scopeRunEnv({ project: tracked("azure") }, azure);
  assert.equal(agentEnv(undefined, azure).AZURE_DEVOPS_EXT_PAT, undefined);
  assert.equal(agentEnv({ AZURE_DEVOPS_EXT_PAT: "from-agents-json" }, azure).AZURE_DEVOPS_EXT_PAT, "from-agents-json");
  // GitHub project: the runner drops the token, and an explicit agents.json env still wins.
  const github = { AZURE_DEVOPS_EXT_PAT: "pat", PATH: "/bin", HOME: "/home/x" };
  scopeRunEnv({ project: tracked("github") }, github);
  assert.equal(github.AZURE_DEVOPS_EXT_PAT, undefined);
  assert.equal(agentEnv({ AZURE_DEVOPS_EXT_PAT: "from-agents-json" }, github).AZURE_DEVOPS_EXT_PAT, "from-agents-json");
});
