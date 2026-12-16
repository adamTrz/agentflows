// Which top-level runner runs have a question open in a child run (#480). A child run's question leaves its parent
// `running`, so the run list and `wait` read the child run folders to say the run needs you.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isActiveRun, type RunDetail } from "../model/run.ts";
import { readRun } from "../runner/host.ts";
import { topRunOf } from "../server/runner-folders.ts";

/**
 * The ids of the active top-level runs in `tops` with a waiting child run folder (`<parent>.<step>`, at any depth) that
 * `has` holds. A child counts only while every run above it is active and is still running the step that started it,
 * the rule the run page's `questionInChildren` uses, so a child a dead runner left waiting doesn't count. Only the
 * children of active top-level runs are read.
 */
export function childWaitingIn(runsDir: string, has: (runId: string) => boolean, tops: readonly { run: { runId: string; status: string } }[]): Set<string> {
  const active = new Set(tops.filter((t) => isActiveRun(t.run.status)).map((t) => t.run.runId));
  const read = new Map<string, RunDetail | undefined>();
  const runOf = (id: string) => (read.has(id) ? read.get(id) : read.set(id, readRun(join(runsDir, id))).get(id));
  const live = (id: string, seen = new Set<string>()): boolean => {
    const r = runOf(id);
    if (!r || !isActiveRun(r.run.status) || seen.has(id)) return false;
    const { parentRunId, parentStep } = r.run;
    if (!parentRunId) return true;
    const parent = runOf(parentRunId);
    return !!parent?.steps.some((s) => s.name === parentStep && s.status === "running") && live(parentRunId, seen.add(id));
  };
  const waiting = readdirSync(runsDir).filter((d) => d.includes(".") && has(d) && active.has(topRunOf(d)) && runOf(d)?.run.status === "waiting" && live(d));
  return new Set(waiting.map(topRunOf));
}
