// Which top-level runner runs have a question open in a child run (#480). A child run's question leaves its parent
// `running`, so the run list and `wait` read the child run folders to say the run needs you.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isActiveRun, type RunDetail } from "../model/run.ts";
import { readRun } from "../runner/host.ts";

/**
 * The ids of the active top-level runs in `tops` with a waiting child run folder, at any depth, that `has` holds. A
 * child belongs to the run its recorded `parentRunId` chain leads to, never to a run whose id merely prefixes its own,
 * and counts only while every run above it is active and is still running the step that started it: the rule the run
 * page's `questionInChildren` uses, so a child a dead runner left waiting doesn't count. Only folders under an active
 * top-level run's id are read, and one that can't be read is skipped.
 */
export function childWaitingIn(runsDir: string, has: (runId: string) => boolean, tops: readonly { run: { runId: string; status: string } }[]): Set<string> {
  const active = new Set(tops.filter((t) => isActiveRun(t.run.status)).map((t) => t.run.runId));
  const read = new Map<string, RunDetail | undefined>();
  const runOf = (id: string) => {
    if (!read.has(id)) {
      let run: RunDetail | undefined;
      try {
        run = readRun(join(runsDir, id));
      } catch {}
      read.set(id, run);
    }
    return read.get(id);
  };
  /** The top-level run `id` belongs to, if every run on the way up is active and runs the step below it. */
  const liveTop = (id: string, seen = new Set<string>()): string | undefined => {
    const r = runOf(id);
    if (!r || !isActiveRun(r.run.status) || seen.has(id)) return undefined;
    const { parentRunId, parentStep } = r.run;
    if (!parentRunId) return id;
    const parent = runOf(parentRunId);
    return parent?.steps.some((s) => s.name === parentStep && s.status === "running") ? liveTop(parentRunId, seen.add(id)) : undefined;
  };
  const underActive = (d: string) => [...active].some((top) => d.startsWith(`${top}.`));
  const waiting = new Set<string>();
  for (const d of readdirSync(runsDir)) {
    if (!has(d) || !underActive(d) || runOf(d)?.run.status !== "waiting" || !runOf(d)?.run.parentRunId) continue;
    const top = liveTop(d);
    if (top && active.has(top)) waiting.add(top);
  }
  return waiting;
}
