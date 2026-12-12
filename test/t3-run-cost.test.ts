import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { t3Runs } from "../src/runs/t3-runs.ts";
import type { StepCost } from "../src/runs/run-usage.ts";

test("T3's totals are read once for a run the list saw ended, and on every ask for an open one (#381)", async () => {
  const runs = [
    { runId: "done", workflow: "flow-ship", status: "completed", endedAt: "2026-12-12T10:00:00Z" },
    { runId: "open", workflow: "flow-ship", status: "running", endedAt: null },
  ];
  const asked: string[][] = [];
  const steps = (id: string): StepCost[] => [{ runId: id, step: "plan", turns: 1, inputTokens: 10, outputTokens: 1, totalTokens: 11, cost: null }];
  const t3 = t3Runs({
    cli: async () => JSON.stringify(runs),
    connected: () => true,
    runInputs: () => new Map(),
    logDir: mkdtempSync(join(tmpdir(), "flows-t3log-")),
    stepCosts: (ids) => (asked.push(ids), new Map(ids.map((id) => [id, steps(id)]))),
  });
  await t3.list();
  const first = await t3.costs!(["done", "open"], { turns: false });
  const second = await t3.costs!(["done", "open"], { turns: false });
  assert.deepEqual(asked, [["done", "open"], ["open"]]);
  assert.deepEqual([...second], [...first]);
});
