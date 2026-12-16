// Which top-level runner runs have a question open in a child run (#480). A child run's question leaves its parent
// `running`, so the run list and `wait` read the child run folders to say the run needs you.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readRun } from "../runner/host.ts";
import { topRunOf } from "../server/runner-folders.ts";

/** The top-level run ids with a child run folder (`<parent>.<step>`, at any depth) that `has` holds and that is waiting. */
export function childWaitingIn(runsDir: string, has: (runId: string) => boolean): Set<string> {
  const waiting = readdirSync(runsDir).filter((d) => d.includes(".") && has(d) && readRun(join(runsDir, d))?.run.status === "waiting");
  return new Set(waiting.map(topRunOf));
}
