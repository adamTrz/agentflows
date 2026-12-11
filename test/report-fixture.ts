// A runner run for the report tests (#337): its record holds inputs, prompts and tokens the report must never carry.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunDetail } from "../src/model/run.ts";

/** A runner run's folder whose record holds inputs and prompts the report must never carry. */
export function runnerRunFolder(project: string, runsDir = mkdtempSync(join(tmpdir(), "flows-report-runs-")), extraLog = "") {
  const dir = join(runsDir, "run-implement-chain-m4x9k2a");
  mkdirSync(join(dir, "steps"), { recursive: true });
  const input = { project, ticket: "SECRET-TICKET-TEXT-4471", base: "main" };
  const prompt = "PROMPT-BODY: plan the change for the ticket";
  const run: RunDetail = {
    run: { runId: "run-implement-chain-m4x9k2a", workflow: "flow-implement-chain", version: 12, title: "Implement chain", status: "stopped", detail: "Cause([Fail(Error: the agent's session closed)])", result: null, parentRunId: null, parentStep: null, input, startedAt: "2026-12-11T09:00:00.000Z", updatedAt: "2026-12-11T09:05:00.000Z", endedAt: "2026-12-11T09:05:00.000Z" },
    steps: [
      { name: "plan", kind: "agent", status: "completed", attempts: 1, detail: prompt, threadId: "s1", result: { message: "Plan written." }, startedAt: "2026-12-11T09:00:00.000Z", endedAt: "2026-12-11T09:02:00.000Z", ran: { agent: "claude", requested: null, via: "default", reported: "opus" } },
      { name: "build", kind: "agent", status: "failed", attempts: 2, detail: `Cause([Fail(Error: agent exited in ${project}/web with code 1)])`, threadId: "s2", result: null, startedAt: "2026-12-11T09:02:00.000Z", endedAt: "2026-12-11T09:05:00.000Z", ran: { agent: "claude", requested: null, via: "default", reported: "opus" } },
    ],
  };
  writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  const events = [
    { at: "2026-12-11T09:00:00.000Z", event: "run_started", run: run.run },
    { at: "2026-12-11T09:00:01.000Z", event: "run_titled", set: { title: "SECRET-TICKET-TEXT-4471" } },
    { at: "2026-12-11T09:00:02.000Z", event: "step_started", step: "build", kind: "agent" },
    { at: "2026-12-11T09:00:03.000Z", event: "step_updated", step: "build", set: { detail: prompt } },
    { at: "2026-12-11T09:05:00.000Z", event: "step_failed", step: "build", set: { status: "failed", detail: `agent exited in ${project}/web` } },
  ];
  writeFileSync(join(dir, "log.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const transcript = [
    { at: "t", kind: "agent", info: { name: "claude-agent-acp", version: "0.31.0" } },
    { at: "t", kind: "user_message_chunk", content: { type: "text", text: prompt } },
    { at: "t", kind: "agent_message_chunk", content: { type: "text", text: `Working in ${project}/web with ghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234.\nTests fail.` } },
    { at: "t", kind: "tool_call", title: "Run npm test", status: "failed", rawInput: { command: "cat .env" } },
  ];
  writeFileSync(join(dir, "steps", "build.jsonl"), transcript.map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(join(dir, "steps", "plan.jsonl"), JSON.stringify(transcript[0]) + "\n");
  writeFileSync(join(dir, "runner.log"), `runner started for ${project}\nGH_TOKEN=ghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234\n${extraLog}`);
  return { runsDir, dir, run, input, prompt };
}

