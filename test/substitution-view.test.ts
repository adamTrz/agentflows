import assert from "node:assert/strict";
import test from "node:test";
import { NOT_REPORTED } from "../src/model/run.ts";
import { substitutionsBody, firstPicks, modelRows, ranLine, type Question } from "../web/src/substitution.ts";

const question: Question = {
  file: "/data/substitutions.json",
  asks: [
    { key: "acpRegistry_github_copilot/gpt-6.1-terra", why: "no agent answers", steps: ["Draft PR text"] },
    { key: "claudeAgent/claude-opus-5-5", why: "claude does not offer it", steps: ["Plan"] },
  ],
  agents: [{ id: "copilot", problem: "copilot is not on PATH" }, { id: "claude", problem: null }],
};

test("the dialog opens on an agent that can run here and sends only answered models, with or without a model", () => {
  assert.deepEqual(firstPicks(question), { "acpRegistry_github_copilot/gpt-6.1-terra": { agent: "claude", model: "" }, "claudeAgent/claude-opus-5-5": { agent: "claude", model: "" } });
  assert.deepEqual(
    substitutionsBody(question, { "acpRegistry_github_copilot/gpt-6.1-terra": { agent: "claude", model: " opus " }, "claudeAgent/claude-opus-5-5": { agent: "", model: "x" }, "other/key": { agent: "claude", model: "" } }),
    { "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" },
  );
});

test("the run marks the models a substitution chose, from start.json or a step's ran, and a step line names it", () => {
  const rows = modelRows(
    { "acpRegistry_github_copilot/gpt-6.1-terra": { agent: "claude", model: "opus", by: "substitution" }, "claudeAgent/opus": { agent: "claude", model: "opus" }, "x/y": { agent: "claude" } },
    [{ ran: { agent: "claude", requested: null, via: "default", reported: "sonnet", substitution: { from: "x/y", to: "claude" } } }, {}],
  );
  assert.deepEqual(rows.map((r) => [r.key, r.substituted]), [["acpRegistry_github_copilot/gpt-6.1-terra", true], ["claudeAgent/opus", false], ["x/y", true]]);
  assert.equal(ranLine(undefined), null);
  assert.equal(
    ranLine({ agent: "claude", requested: "opus", via: "option", reported: NOT_REPORTED, substitution: { from: "acpRegistry_github_copilot/gpt-6.1-terra", to: "claude/opus" }, dropped: [{ id: "effort", value: "high", why: "claude offers no effort option" }] }),
    "ran on claude (opus), substituted for acpRegistry_github_copilot/gpt-6.1-terra; dropped effort=high (claude offers no effort option)",
  );
  // A step whose own model the picked agent does not offer says which model it fell back from (#528).
  assert.equal(ranLine({ agent: "claude", requested: null, via: "the agent's default", reported: "sonnet", fallback: "claude-fable-5-2" }), "ran on claude (sonnet), fell back from claude-fable-5-2");
  assert.deepEqual(modelRows({ "claudeAgent/claude-fable-5-2": { agent: "claude", fallback: "claude-fable-5-2" } }, []).map((r) => r.fallback), ["claude-fable-5-2"]);
});
