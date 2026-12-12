import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { t3Runs } from "../src/runs/t3-runs.ts";
import type { StepCost } from "../src/runs/run-usage.ts";

test("T3's totals are read once for a run the list saw ended a minute ago or more, and on every ask for an open or just-ended one (#381)", async () => {
  const runs: { runId: string; workflow: string; status: string; endedAt: string | null }[] = [
    { runId: "done", workflow: "flow-ship", status: "completed", endedAt: "2026-01-01T10:00:00Z" },
    { runId: "open", workflow: "flow-ship", status: "running", endedAt: null },
    // T3 may still be writing its last turn's tokens.
    { runId: "just", workflow: "flow-ship", status: "completed", endedAt: new Date().toISOString() },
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
  const first = await t3.costs!(["done", "open", "just"], { turns: false });
  const second = await t3.costs!(["done", "open", "just"], { turns: false });
  assert.deepEqual(asked, [["done", "open", "just"], ["open", "just"]]);
  assert.deepEqual([...second], [...first]);
  // A run T3 opened again is read afresh.
  runs[0] = { ...runs[0], status: "running", endedAt: null };
  await t3.list();
  await t3.costs!(["done"], { turns: false });
  assert.deepEqual(asked.at(-1), ["done"]);
  // A run T3 stops listing is forgotten: listed again, it is read again.
  runs[0] = { ...runs[0], status: "completed", endedAt: "2026-01-01T10:00:00Z" };
  await t3.list();
  await t3.costs!(["done"], { turns: false });
  const gone = runs.shift()!;
  await t3.list();
  runs.unshift(gone);
  await t3.list();
  const before = asked.length;
  await t3.costs!(["done"], { turns: false });
  assert.equal(asked.length, before + 1);
});
