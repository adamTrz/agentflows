// Where a run was started from (#303), for the "Continue in <App>" dialog's preselected app. serve notes the origin a
// start request names in `<data>/runs/started-from.json`, keyed by run id, as it notes retries in retries.json. Each
// entry is `{ from, at }`: the origin and when the start was noted.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STARTS_FROM_REQUEST, type RunSource, type StartedFrom } from "../model/run.ts";

const fileOf = (runsDir: string) => join(runsDir, "started-from.json");
type Noted = { from: StartedFrom; at: string };
/** How long a tag is kept for a run with no folder under runs/: long enough for any start to make its folder. */
export const UNSEEN_RUN_TAG_MS = 24 * 60 * 60 * 1000;
// The run view polls startedFromOf, so the parsed file is kept and read again only when its mtime or size changes.
const cache = new Map<string, { mtimeMs: number; size: number; noted: Record<string, Noted> }>();
const read = (runsDir: string): Record<string, Noted> => {
  const file = fileOf(runsDir);
  if (!existsSync(file)) return {};
  const { mtimeMs, size } = statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.noted;
  const noted = JSON.parse(readFileSync(file, "utf8"));
  cache.set(file, { mtimeMs, size, noted });
  return noted;
};

/** The origin a start request names, checked; undefined when it names none. Throws a 400 for anything else. */
export function requestedStart(value: unknown): StartedFrom | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (STARTS_FROM_REQUEST.includes(value as StartedFrom)) return value as StartedFrom;
  throw Object.assign(new Error(`startedFrom is ${STARTS_FROM_REQUEST.map((v) => `"${v}"`).join(" or ")}, or left out for a start from the browser or the CLI.`), { status: 400 });
}

/**
 * Notes where a run was started from. It runs after the run began, so a started-from.json that can't be read doesn't fail
 * the start: it is moved aside (started-from.json.bad, or a dated name when that is taken) and a new one begun. It only
 * steers which app the dialog preselects, so losing its old entries costs a preselection, not a record. So the file doesn't
 * grow forever, each write drops the entries of runs that have no folder under runs/ (deleted by cleanup, or a T3 run)
 * and were noted more than a day ago; a fresh tag is kept while its run is still making its folder.
 */
export function noteStartedFrom(runsDir: string, runId: string, from: StartedFrom) {
  const file = fileOf(runsDir);
  let noted: Record<string, Noted>;
  try {
    noted = read(runsDir);
    if (!noted || typeof noted !== "object" || Array.isArray(noted)) throw new Error("not an object");
  } catch {
    renameSync(file, existsSync(`${file}.bad`) ? `${file}.${Date.now()}.bad` : `${file}.bad`);
    noted = {};
  }
  const tmp = `${file}.${process.pid}.tmp`;
  // Only runner runs need an entry (a T3 run counts as T3 by its engine). An entry with no `at` counts as old.
  const now = Date.now();
  const fresh = (n: Noted) => now - (Date.parse(n?.at) || 0) < UNSEEN_RUN_TAG_MS;
  const kept = Object.fromEntries(Object.entries(noted).filter(([id, n]) => fresh(n) || existsSync(join(runsDir, id))));
  writeFileSync(tmp, JSON.stringify({ ...kept, [runId]: { from, at: new Date(now).toISOString() } }, null, 2) + "\n");
  renameSync(tmp, file);
}

/**
 * Where a top-level run was started from: T3 for any run on T3's engine, else what its start noted, else null (browser
 * or CLI). Starts are noted by the started run's own id, and both callers (the run view's dialog, `agentflows handoff`)
 * hand off only top-level runs.
 */
export function startedFromOf(runsDir: string, runId: string, source: RunSource): StartedFrom | null {
  if (source === "t3") return "t3";
  try {
    const from = read(runsDir)[runId]?.from;
    return STARTS_FROM_REQUEST.includes(from as StartedFrom) ? (from as StartedFrom) : null;
  } catch {
    return null;
  }
}
