// shortcut: reads T3's own database, read-only, for what its CLI does not report (run inputs, token use, linked PRs); breaks if T3 changes its schema.
// Serve and `agentflows handoff` both read it through here, so a schema change is fixed in one place.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { StepCost } from "./run-usage.ts";

/** The T3 home this machine uses: `T3CODE_HOME`, or `~/.t3`. */
export const t3Home = () => process.env.T3CODE_HOME ?? join(homedir(), ".t3");

/** T3's database file under `t3HomeDir`: where T3 keeps its runs, so it's there once T3 has run on this machine. */
export const t3DbFile = (t3HomeDir: string) => join(t3HomeDir, "userdata", "statev2.sqlite");

let sqlite: typeof import("node:sqlite") | undefined;

/**
 * `node:sqlite`, loaded on first use. Node 24 marks it experimental and prints an ExperimentalWarning when it loads; a
 * static import would print it on every CLI command, even `--help`. Loading it here, with that one warning dropped,
 * keeps it quiet. Node 26 loads it without a warning.
 */
export function sqliteModule(): typeof import("node:sqlite") {
  if (sqlite) return sqlite;
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning instanceof Error ? warning.message : warning).startsWith("SQLite is an experimental feature")) return;
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
  return sqlite;
}

/**
 * Opens T3's database under `t3HomeDir` read-only and returns `read(db)`, or `fallback` when the file is missing or a
 * read fails; `onError` hears why it failed.
 */
export function readT3Db<T>(t3HomeDir: string, read: (db: DatabaseSync) => T, fallback: T, onError: (e: Error) => void = () => {}): T {
  const file = t3DbFile(t3HomeDir);
  if (!existsSync(file)) return fallback;
  let db: DatabaseSync | undefined;
  try {
    db = new (sqliteModule().DatabaseSync)(file, { readOnly: true });
    return read(db);
  } catch (e) {
    onError(e as Error);
    return fallback;
  } finally {
    db?.close();
  }
}

/** The inputs of T3's Flows runs (workflows named `flow-…`), by run id; only `runId`'s when given. */
export function t3RunInputs(db: DatabaseSync, runId?: string) {
  const rows = (
    runId === undefined
      ? db.prepare("SELECT run_id, input_json FROM workflow_runs WHERE workflow LIKE 'flow-%'").all()
      : db.prepare("SELECT run_id, input_json FROM workflow_runs WHERE workflow LIKE 'flow-%' AND run_id = ?").all(runId)
  ) as { run_id: string; input_json: string | null }[];
  return new Map(rows.map((r) => [r.run_id, JSON.parse(r.input_json ?? "{}") as Record<string, unknown>]));
}

/** The PRs T3 linked to the steps' threads. */
export function t3LinkedPrs(db: DatabaseSync, steps: { name: string; threadId?: string | null }[]) {
  const ask = db.prepare("SELECT url FROM projection_thread_pull_requests WHERE thread_id = ?");
  return steps.filter((s) => s.threadId).flatMap((s) => (ask.all(s.threadId!) as { url: string }[]).map((r) => ({ step: s.name, url: r.url })));
}

/**
 * By run id, the token use of each of `runIds` and its subflow runs, one entry per agent thread: a thread that later
 * steps continue counts once, under the step that opened it. Only turns that reported tokens count, so a turn still
 * running is left out. T3 reports tokens per turn (cached input included in its input count) and no cost.
 */
export function t3StepCosts(db: DatabaseSync, runIds: string[]): Map<string, StepCost[]> {
  const out = new Map<string, StepCost[]>(runIds.map((id) => [id, []]));
  if (!runIds.length) return out;
  const rows = db
    .prepare(
      `WITH RECURSIVE roots(root) AS (SELECT value FROM json_each(?)),
       tree(root, run_id) AS (
         SELECT root, root FROM roots
         UNION ALL SELECT tree.root, r.run_id FROM workflow_runs r JOIN tree ON r.parent_run_id = tree.run_id),
       threads AS (
         SELECT tree.root, s.thread_id, s.run_id, s.name, ROW_NUMBER() OVER (PARTITION BY tree.root, s.thread_id ORDER BY s.started_at, s.name) AS n
         FROM tree JOIN workflow_steps s ON s.run_id = tree.run_id WHERE s.kind = 'agent' AND s.thread_id IS NOT NULL)
       SELECT t.root, t.run_id AS runId, t.name AS step,
         COUNT(json_extract(p.payload_json, '$.turnTokenUsage.inputTokens')) AS turns,
         COALESCE(SUM(json_extract(p.payload_json, '$.turnTokenUsage.inputTokens')), 0) AS inputTokens,
         COALESCE(SUM(json_extract(p.payload_json, '$.turnTokenUsage.outputTokens')), 0) AS outputTokens
       FROM threads t LEFT JOIN orchestration_v2_projection_provider_turns p ON p.thread_id = t.thread_id
       WHERE t.n = 1 GROUP BY t.root, t.thread_id HAVING COUNT(json_extract(p.payload_json, '$.turnTokenUsage.inputTokens')) > 0 ORDER BY t.root, MIN(p.started_at)`,
    )
    .all(JSON.stringify(runIds)) as { root: string; runId: string; step: string; turns: number; inputTokens: number; outputTokens: number }[];
  for (const r of rows)
    out.get(r.root)!.push({ runId: r.runId, step: r.step, turns: r.turns, inputTokens: r.inputTokens, outputTokens: r.outputTokens, totalTokens: r.inputTokens + r.outputTokens, cost: null });
  return out;
}
