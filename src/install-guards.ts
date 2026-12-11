// The checks before a compiled flow is written over an installed one, for `agentflows install`, `compile --out` and serve.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { installedProject, workflowName, type Library } from "./compiler/compile.ts";
import type { Flow } from "./model/flow.ts";
import { isOpenRun, type ListedRun, type RunSource } from "./model/run.ts";
import { aboutRun } from "./run-about.ts";

/** Whether `dir` is in this machine's live T3 home, `~/.t3`. */
export function liveT3Home(dir: string) {
  const live = resolve(homedir(), ".t3");
  const abs = resolve(dir);
  return abs === live || abs.startsWith(live + "/");
}

/** Whether writing a compiled flow over this installed file changes what it does. */
export const replacesChanged = (installed: string, hash: string) => !!installed && !installed.includes(`(hash ${hash})`);

/**
 * Refuses to replace an installed flow compiled from another project's `.agentflows/flows`, since the ids clash.
 * A project folder that is gone (moved, renamed, deleted) does not block, and `force` replaces it; both return a note saying so.
 */
export function refuseOtherProject(installed: string, flowId: string, library: Library, force: boolean, how: string): string {
  const from = installedProject(installed);
  if (!from) return "";
  const file = library.fileOf(flowId);
  const ours = library.sourceOf(flowId) === "project" && file ? file.slice(0, file.indexOf("/.agentflows/flows/")) : null;
  if (from === ours) return "";
  if (!existsSync(from)) return `Replaced ${workflowName(flowId)} installed from ${from}, which no longer exists.`;
  if (!force) {
    const what = ours ? `project ${ours}` : library.sourceOf(flowId) === "personal" ? "your personal flows" : "the built-in examples";
    throw Object.assign(new Error(`${workflowName(flowId)} is installed from project ${from}, and this "${flowId}" comes from ${what}. Installing would replace the other project's flow; rename one of them, or ${how}.`), { status: 409 });
  }
  return `Replaced ${workflowName(flowId)} installed from project ${from}.`;
}

/** Where to look for a flow's open runs. `reachable` asks the T3 CLI; it is left out when none is configured. */
export type OpenRunsCheck = {
  reachable?: () => Promise<boolean>;
  list: () => Promise<{ run: ListedRun & { runId: string }; input: Record<string, unknown> | undefined; source: RunSource }[]>;
};

/**
 * Replacing an installed flow retires its open T3 runs, so that is refused while it has any, or while T3
 * cannot say. `force` finishes the refusal with how to install anyway.
 */
export async function refuseOverOpenRuns(flow: Flow, check: OpenRunsCheck, force: string) {
  const refuse = (message: string) => {
    throw Object.assign(new Error(message), { status: 409 });
  };
  if (check.reachable && !(await check.reachable()))
    refuse(`T3 is not answering, so Flows cannot check ${flow.name} for open runs, which installing the changed flow would retire. Try again when T3 answers, or ${force}.`);
  const open = (await check.list()).filter((r) => r.source === "t3" && r.run.workflow === workflowName(flow.id) && isOpenRun(r.run.status));
  const about = open.map(({ run, input }) => `"${(input && aboutRun(flow, input)) || run.title}"`).join(", ");
  if (open.length === 1) refuse(`${flow.name} has an open run on T3 (${about}). Installing the changed flow would retire it. Wait for it to end, or ${force}.`);
  if (open.length > 1) refuse(`${flow.name} has ${open.length} open runs on T3 (${about}). Installing the changed flow would retire them. Wait for them to end, or ${force}.`);
}
