// shortcut: reads T3's own database, read-only, for what its CLI does not report (run inputs, token use, linked PRs); breaks if T3 changes its schema.
// Serve and `agentflows handoff` both read it through here, so a schema change is fixed in one place.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The T3 home this machine uses: `T3CODE_HOME`, or `~/.t3`. */
export const t3Home = () => process.env.T3CODE_HOME ?? join(homedir(), ".t3");

/**
 * Opens T3's database under `t3HomeDir` read-only and returns `read(db)`, or `fallback` when the file is missing or a
 * read fails; `onError` hears why it failed.
 */
export function readT3Db<T>(t3HomeDir: string, read: (db: DatabaseSync) => T, fallback: T, onError: (e: Error) => void = () => {}): T {
  const file = join(t3HomeDir, "userdata", "statev2.sqlite");
  if (!existsSync(file)) return fallback;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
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
