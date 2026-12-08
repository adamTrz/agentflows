import "./git-isolation.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import type { AgentModels } from "../src/server/agent-models.ts";
import { startServer } from "../src/server/server.ts";
import type { Scenario } from "./fixtures/fake-acp/agent.ts";
import { modelGroups, pickerValue, withSaved } from "../web/src/model-picker.ts";
import { effortOption } from "../src/model/effort.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const FAKE = new URL("fixtures/fake-acp/agent.ts", import.meta.url).pathname;

test("the model picker endpoint lists each agent's detected models, detects once per agents.json, and again on ?fresh=1", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flows-models-"));
  const home = openHome(root);
  const scenario = (name: string, more: Partial<Scenario>) => {
    const file = join(root, `${name}.json`);
    writeFileSync(file, JSON.stringify({ log: join(root, `${name}.log`), sessions: [], ...more } satisfies Scenario));
    return [process.execPath, FAKE, file];
  };
  const sessions = (name: string) => (existsSync(join(root, `${name}.log`)) ? readFileSync(join(root, `${name}.log`), "utf8").split("\n").filter((l) => l.includes('"pid"')).length : 0);
  const agents = {
    // The built-in agents are pointed at missing commands, so the test never opens a real agent.
    claude: { command: [join(root, "no-claude")] },
    codex: { command: [join(root, "no-codex")] },
    copilot: { command: scenario("copilot", {}), aliases: ["acpRegistry_github_copilot"], modelArg: "--model" },
    fake: { command: scenario("fake", { models: ["default", "m1", "m2"], options: { reasoning_effort: ["low", "high"] } }), aliases: ["fakeInstance"] },
  };
  writeFileSync(join(root, "agents.json"), JSON.stringify(agents));
  const server = startServer({ home, token: "test-token", port: 0, workflowsDir: null, t3Cli: null, runAdapters: [], notify: () => {} });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (path: string) => {
    const res = await fetch(base + path, { headers: { authorization: "Bearer test-token" } });
    assert.equal(res.status, 200);
    return ((await res.json()) as { agents: AgentModels[] }).agents;
  };

  const listed = await get("/api/agents/models");
  assert.deepEqual(
    listed.map(({ problem, ...a }) => ({ ...a, problem: problem && /does not exist/.test(problem) })),
    [
      { id: "claude", instanceId: "claudeAgent", instanceIds: ["claudeAgent", "claude"], models: null, efforts: [], problem: true },
      { id: "copilot", instanceId: "acpRegistry_github_copilot", instanceIds: ["acpRegistry_github_copilot", "copilot"], models: null, efforts: [], problem: undefined },
      { id: "codex", instanceId: "codex", instanceIds: ["codex"], models: null, efforts: [], problem: true },
      // The agent's own `default` is left out: the picker's "Flow default" stands for it.
      { id: "fake", instanceId: "fakeInstance", instanceIds: ["fakeInstance", "fake"], models: ["m1", "m2"], efforts: ["low", "high"], problem: undefined },
    ],
  );
  assert.deepEqual([sessions("copilot"), sessions("fake")], [1, 1]);

  await get("/api/agents/models");
  assert.deepEqual([sessions("copilot"), sessions("fake")], [1, 1], "a second call reuses the detection");

  await get("/api/agents/models?fresh=1");
  assert.deepEqual([sessions("copilot"), sessions("fake")], [2, 2], "?fresh=1 detects again");

  writeFileSync(join(root, "agents.json"), JSON.stringify({ ...agents, fake: { ...agents.fake, aliases: ["renamed"] } }));
  const changed = await get("/api/agents/models");
  assert.deepEqual([sessions("copilot"), sessions("fake")], [3, 3], "a changed agents.json detects again");
  assert.equal(changed.find((a) => a.id === "fake")?.instanceId, "renamed");
});

test("the picker groups models by agent, and falls back to the fixed list for an agent that lists none or isn't found", () => {
  const agent = (a: Partial<AgentModels> & Pick<AgentModels, "id" | "instanceIds">): AgentModels => ({ instanceId: a.instanceIds[0], models: null, efforts: [], ...a });
  const groups = modelGroups([
    agent({ id: "claude", instanceIds: ["claudeAgent", "claude"], models: ["claude-opus-5-5", "sonnet"] }),
    agent({ id: "copilot", instanceIds: ["acpRegistry_github_copilot", "copilot"] }),
    agent({ id: "codex", instanceIds: ["codex"], models: ["gpt-6.2-sol"], efforts: ["low", "high"] }),
    agent({ id: "other", instanceIds: ["other"], problem: "not on PATH" }),
  ]);
  assert.deepEqual(groups, [
    { label: "Claude", choices: [{ label: "Opus 5.5", value: "claudeAgent|claude-opus-5-5" }, { label: "sonnet", value: "claudeAgent|sonnet" }] },
    {
      label: "Copilot (doesn't list its models)",
      choices: [
        { label: "Copilot GPT-6.1 Terra, medium effort", value: "acpRegistry_github_copilot|gpt-6.1-terra|medium" },
        { label: "Copilot GPT-6.1 Terra, high effort", value: "acpRegistry_github_copilot|gpt-6.1-terra|high" },
      ],
    },
    {
      label: "Codex",
      choices: [
        { label: "GPT-6.2 Sol", value: "codex|gpt-6.2-sol" },
        { label: "GPT-6.2 Sol, low effort", value: "codex|gpt-6.2-sol|low" },
        { label: "GPT-6.2 Sol, high effort", value: "codex|gpt-6.2-sol|high" },
      ],
    },
    // An agent with no fixed entries and no models has nothing to pick.
  ]);
  // Until detection answers, or when it fails, the picker shows the whole fixed list by agent.
  assert.deepEqual(modelGroups(null).map((g) => [g.label, g.choices.length]), [["Claude", 2], ["Copilot", 2], ["Codex", 2]]);
  assert.equal(modelGroups([agent({ id: "codex", instanceIds: ["codex"], problem: "missing" })])[0].label, "Codex (can't run here)");
  // A step that names the agent by its id rather than its alias still matches the listed choice.
  const claude = [agent({ id: "claude", instanceIds: ["claudeAgent", "claude"], models: ["sonnet"] })];
  assert.equal(pickerValue(claude, "claude", "sonnet"), "claudeAgent|sonnet");
  assert.equal(pickerValue(null, "claude", "sonnet", "high"), "claude|sonnet|high");
});

test("a saved model the picker doesn't list stays one choice in its agent's group, with why", () => {
  const agent = (a: Partial<AgentModels> & Pick<AgentModels, "id" | "instanceIds">): AgentModels => ({ instanceId: a.instanceIds[0], models: null, efforts: [], ...a });
  const agents = [agent({ id: "claude", instanceIds: ["claudeAgent", "claude"], models: ["sonnet"], efforts: ["high"] }), agent({ id: "codex", instanceIds: ["codex"], problem: "not on PATH" }), agent({ id: "copilot", instanceIds: ["acpRegistry_github_copilot", "copilot"] })];
  const groups = modelGroups(agents);

  const stale = withSaved(groups, agents, "claudeAgent|opus-4-1");
  assert.deepEqual(stale.groups[0].choices.map((c) => c.value), ["claudeAgent|opus-4-1", "claudeAgent|sonnet", "claudeAgent|sonnet|high"], "the listed models stay pickable");
  assert.equal(stale.groups[0].choices[0].label, "opus-4-1 (saved)");
  assert.equal(stale.hint, "Claude doesn't list opus-4-1 now, so a run would stop at this step. Pick one it lists.");
  assert.match(withSaved(groups, agents, "claudeAgent|sonnet|low").hint!, /doesn't offer low effort for sonnet now, so a run drops it/);
  assert.match(withSaved(groups, agents, "codex|gpt-6.2-sol").hint!, /^Codex can't run here \(not on PATH\)/);
  // Copilot lists no models, so its fixed entries stand in; a saved model outside them can't be checked.
  const copilot = withSaved(groups, agents, "acpRegistry_github_copilot|gpt-5.2");
  assert.equal(copilot.groups.find((g) => g.label === "Copilot (doesn't list its models)")?.choices[0].value, "acpRegistry_github_copilot|gpt-5.2");
  assert.match(copilot.hint!, /doesn't list its models, so gpt-5\.2 can't be checked here; a run passes it as is/);
  const unknown = withSaved(groups, agents, "nobody|m1");
  assert.deepEqual(unknown.groups.at(-1), { label: "Saved (nobody)", choices: [{ label: "m1 (saved)", value: "nobody|m1" }] });
  assert.match(unknown.hint!, /No agent in agents.json is named nobody/);
  // A listed model and no model need no hint.
  assert.deepEqual(withSaved(groups, agents, "claudeAgent|sonnet"), { groups });
  assert.deepEqual(withSaved(groups, agents, ""), { groups });
  // Before detection answers, or when it fails, a saved model outside the fixed list joins its agent's fixed group, or a
  // group named after the id it carries, and the hint says it isn't from the fixed list.
  const fixed = modelGroups(null);
  const known = withSaved(fixed, null, "claudeAgent|opus-4-1");
  assert.equal(known.groups.find((g) => g.label === "Claude")?.choices[0].value, "claudeAgent|opus-4-1");
  assert.equal(known.hint, "This step's model, opus-4-1 for claudeAgent, isn't in the fixed list, so it's shown as saved and can't be checked here.");
  assert.deepEqual(withSaved(fixed, null, "custom|m1").groups.at(-1), { label: "Saved (custom)", choices: [{ label: "m1 (saved)", value: "custom|m1" }] });
  assert.deepEqual(withSaved(fixed, null, "claudeAgent|claude-opus-5-5"), { groups: fixed });
});

test("an agent's reasoning effort is found under either id an agent uses", () => {
  assert.equal(effortOption([{ id: "model" }, { id: "effort" }])?.id, "effort");
  assert.equal(effortOption([{ id: "reasoning_effort" }])?.id, "reasoning_effort");
  assert.equal(effortOption([{ id: "mode" }]), undefined);
});
