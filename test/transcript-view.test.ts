import assert from "node:assert/strict";
import test from "node:test";
import { costLabel, resumeCommand, transcriptEntries } from "../web/src/transcript.ts";

const at = "2026-12-04T10:00:00.000Z";

test("a transcript reads as prompts, joined agent replies and each tool call once with its last status", () => {
  const entries = transcriptEntries([
    { at, kind: "session", sessionId: "s1", runtimeMode: "full-access", runtimeModeFrom: "user config" },
    { at, kind: "prompt", text: "Do it." },
    { at, kind: "agent_thought_chunk", content: { type: "text", text: "Thinking" } },
    { at, kind: "agent_message_chunk", content: { type: "text", text: "Opened " } },
    { at, kind: "agent_message_chunk", content: { type: "text", text: "the PR." } },
    { at, kind: "tool_call", toolCallId: "t1", title: "gh pr create", status: "pending" },
    { at, kind: "tool_call_update", toolCallId: "t1", status: "completed" },
    { at, kind: "usage_update", used: 10 },
    { at, kind: "submitted", exit: "done" },
  ]);
  assert.deepEqual(
    entries.map((e) => [e.who, e.text]),
    [
      ["note", "Opened session s1 (full-access, from the user config)"],
      ["prompt", "Do it."],
      ["thought", "Thinking"],
      ["agent", "Opened the PR."],
      ["tool", "gh pr create (completed)"],
      ["note", "Submitted a result with exit done"],
    ],
  );
});

test("an answered permission says who answered it: the runner for its own tool, for a read in its folders or a call approved for the step, a person, or the step's mode, and an unknown answerer only the answer", () => {
  const entries = transcriptEntries([
    { at, kind: "permission_answered", title: "agentflows: submit_output", text: "", allowed: true, by: "agentflows" },
    { at, kind: "permission_answered", title: "agentflows: submit_output", text: "", allowed: false, by: "agentflows" },
    { at, kind: "permission_answered", title: "rm -rf build", text: "", allowed: false, by: "person" },
    { at, kind: "permission_answered", title: "npm test", text: "", allowed: true, always: true, by: "person" },
    { at, kind: "permission_answered", title: "Read a.md", text: "", allowed: true, by: "own-folders" },
    { at, kind: "permission_answered", title: "npm run lint", text: "", allowed: true, by: "approved-for-step" },
    { at, kind: "permission_answered", title: "gh pr create", text: "", allowed: true, by: "full-access" },
    { at, kind: "permission_answered", title: "git push", text: "", allowed: true, by: "" },
    { at, kind: "permission_answered", title: "npm publish", text: "", allowed: false, by: "someone-else" },
  ]);
  assert.deepEqual(
    entries.map((e) => e.text),
    [
      "agentflows allowed its own tool without asking: agentflows: submit_output",
      "agentflows denied its own tool without asking: agentflows: submit_output",
      "Denied when asked: rm -rf build",
      "Allowed for this step when asked: npm test",
      "Allowed without asking, as it only reads inside the step's folder or the run's files: Read a.md",
      "Allowed without asking, like a call approved for this step: npm run lint",
      "Allowed by the full-access mode: gh pr create",
      "Allowed: git push",
      "Denied: npm publish",
    ],
  );
});

test("the resume command is the agent's own CLI, quoted, and none for an agent without a known one", () => {
  assert.equal(resumeCommand("claude", "abc-123"), "claude --resume abc-123");
  assert.equal(resumeCommand("copilot", "4f1c2d3e-0a1b-4c5d-9e8f-123456789abc"), "copilot --resume 4f1c2d3e-0a1b-4c5d-9e8f-123456789abc");
  assert.equal(resumeCommand("codex", "019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b"), "codex resume 019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b");
  assert.equal(resumeCommand("claude", "--dangerously-skip-permissions"), null);
  assert.equal(resumeCommand("claude", "a b"), null);
  assert.equal(resumeCommand("fake", "abc"), null);
  assert.equal(resumeCommand("claude", undefined), null);
});

test("cost shows where the agent reports it, and n/a where it does not", () => {
  assert.equal(costLabel({ amount: 0.012, currency: "USD" }), "$0.012");
  assert.equal(costLabel({ amount: 2.5, currency: "EUR" }), "EUR 2.50");
  assert.equal(costLabel(undefined), "n/a");
});

test("a loaded session's replayed history is shown once, and user message chunks are left out", () => {
  const entries = transcriptEntries([
    { at, kind: "prompt", text: "First." },
    { at, kind: "agent_message_chunk", content: { type: "text", text: "Earlier reply." } },
    { at, kind: "resuming", sessionId: "s1", method: "session/load" },
    { at, kind: "user_message_chunk", content: { type: "text", text: "First." } },
    { at, kind: "agent_message_chunk", content: { type: "text", text: "Earlier reply." } },
    { at, kind: "model", reported: "m2" },
    { at, kind: "prompt", text: "Submit." },
    { at, kind: "agent_message_chunk", content: { type: "text", text: "Submitted." } },
  ]);
  assert.deepEqual(
    entries.map((e) => [e.who, e.text]),
    [
      ["prompt", "First."],
      ["agent", "Earlier reply."],
      ["note", "Resuming session s1 (its history replayed, not shown again)"],
      ["note", "Model: m2"],
      ["prompt", "Submit."],
      ["agent", "Submitted."],
    ],
  );
});

test("a T3 thread's messages read as the prompt and agent replies, and T3's error as a note", () => {
  const entries = transcriptEntries([
    { at, kind: "t3_message", role: "user", text: "Fix it." },
    { at, kind: "t3_message", role: "assistant", text: "Looking at the test." },
    { at, kind: "t3_error", text: "provider exited" },
  ]);
  assert.deepEqual(
    entries.map((e) => [e.who, e.text]),
    [
      ["prompt", "Fix it."],
      ["agent", "Looking at the test."],
      ["note", "T3 reported: provider exited"],
    ],
  );
});
