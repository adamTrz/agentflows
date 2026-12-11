// Putting a flow's compiled T3 workflow file where T3 runs it (#366): serve's install, `agentflows install` (through
// serve) and `agentflows compile --out` all come here, so they refuse alike and raise the version alike.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compileFlow, installedProject, loadLibrary, workflowName, type Library } from "./compiler/compile.ts";
import type { Flow } from "./model/flow.ts";
import { isOpenRun, type ListedRun, type RunSource } from "./model/run.ts";
import { flowLayers, runtimeModeOf, type Home } from "./home.ts";
import { aboutRun } from "./run-about.ts";
import { saveFlow } from "./save-flow.ts";
import { retrustOwnWrite, trustNeeded, type TrustAsk } from "./trust.ts";

/** Where the file goes: T3's workflows folder (install), or one file (`compile --out`). */
export type InstallTarget = { workflowsDir: string } | { file: string };

/** Where to look for a flow's open runs. `reachable` asks the T3 CLI; it is left out when none is configured. */
export type OpenRunsCheck = {
  reachable?: () => Promise<boolean>;
  list: () => Promise<{ run: ListedRun & { runId: string }; input: Record<string, unknown> | undefined; source: RunSource }[]>;
};

export type InstallDeps = {
  home: Home;
  openRuns: OpenRunsCheck;
  /**
   * Called when the flow uses a project that isn't trusted as it is now. Resolving means the person trusted it, and the
   * install goes on without checking again; throwing refuses the install. Serve throws the 409 trust list; the CLI asks.
   */
  askTrust: (ask: TrustAsk) => Promise<void>;
};

export type Installed = { path: string; version: number; hash: string; note: string };

const FORCE = "pass --force to agentflows install or compile --out";

/**
 * Compiles `flowId` from `project`'s library and writes it to `target`, refusing (an Error with `status`) in this order:
 * a target in the live `~/.t3` (403, unless AGENTFLOWS_ALLOW_LIVE_T3=1); an untrusted project (whatever `askTrust`
 * throws); a file installed from another project (409); a changed file while T3 has open runs of it or can't say (409).
 * `force` skips the last two. A changed body under the same version raises the flow's version first, since T3 replays
 * runs by step name. Nothing is written before every refusal has passed.
 */
export async function installFlow(req: { flowId: string; project: string | null; target: InstallTarget; force: boolean }, deps: InstallDeps): Promise<Installed> {
  const { flowId, project, force } = req;
  const { home } = deps;
  const where = "file" in req.target ? req.target.file : req.target.workflowsDir;
  if (liveT3Home(where) && process.env.AGENTFLOWS_ALLOW_LIVE_T3 !== "1")
    throw Object.assign(new Error("Refusing to write into ~/.t3. Set AGENTFLOWS_ALLOW_LIVE_T3=1 to install into the live T3 home."), { status: 403 });
  const libraryFor = () => loadLibrary(flowLayers(home, project));
  let lib = libraryFor();
  // An installed flow runs on T3 whenever T3 starts it, so it is trusted before it is installed (#165).
  const ask = trustNeeded(home, project, lib, flowId);
  if (ask) {
    await deps.askTrust(ask);
    lib = libraryFor();
  }
  let compiled = compileFlow(flowId, lib, "t3", runtimeModeOf(home));
  const path = "file" in req.target ? req.target.file : join(req.target.workflowsDir, compiled.fileName);
  const installed = existsSync(path) ? readFileSync(path, "utf8") : "";
  const replaced = refuseOtherProject(installed, flowId, lib, force);
  const flow = lib.get(flowId)!;
  const changed = replacesChanged(installed, compiled.hash);
  if (changed && !force) await refuseOverOpenRuns(flow, deps.openRuns);
  let note = replaced;
  const sameVersion = installed.includes(`"version": ${flow.version},`) && installed.includes(`const PREFIX = "${workflowName(flowId)}"`);
  if (changed && sameVersion) {
    // T3 replays runs by step name; changing a body under the same version would corrupt open runs.
    // shortcut: a built-in flow is never rewritten in the package, so its raised version becomes a personal copy that
    // freezes it and hides later built-in updates; give built-ins a version that outpaces such copies if that bites.
    const source = lib.sourceOf(flowId);
    flow.version += 1;
    const from = lib.fileOf(flowId);
    const before = from && existsSync(from) ? readFileSync(from, "utf8") : "";
    const file = saveFlow(home, flow, source === "project" ? "project" : "personal", project);
    // The project's trust was checked above; the raised version is Flows' own change, not the repo's (#165).
    if (project && source === "project") retrustOwnWrite(home, project, file, before);
    compiled = compileFlow(flowId, libraryFor(), "t3", runtimeModeOf(home));
    note = [
      note,
      "Raised the version because the flow changed; runs of the old version will show as retired.",
      source === "built-in" ? `Saved your own copy at ${file}, so the built-in ${flowId} no longer applies; delete that file to go back to it.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, compiled.source);
  return { path, version: flow.version, hash: compiled.hash, note };
}

/** Whether `dir` is in this machine's live T3 home, `~/.t3`. */
function liveT3Home(dir: string) {
  const live = resolve(homedir(), ".t3");
  const abs = resolve(dir);
  return abs === live || abs.startsWith(live + "/");
}

/** Whether writing a compiled flow over this installed file changes what it does. */
const replacesChanged = (installed: string, hash: string) => !!installed && !installed.includes(`(hash ${hash})`);

/**
 * Refuses to replace an installed flow compiled from another project's `.agentflows/flows`, since the ids clash.
 * A project folder that is gone (moved, renamed, deleted) does not block, and `force` replaces it; both return a note saying so.
 */
function refuseOtherProject(installed: string, flowId: string, library: Library, force: boolean): string {
  const from = installedProject(installed);
  if (!from) return "";
  const file = library.fileOf(flowId);
  const ours = library.sourceOf(flowId) === "project" && file ? file.slice(0, file.indexOf("/.agentflows/flows/")) : null;
  if (from === ours) return "";
  if (!existsSync(from)) return `Replaced ${workflowName(flowId)} installed from ${from}, which no longer exists.`;
  if (!force) {
    const what = ours ? `project ${ours}` : library.sourceOf(flowId) === "personal" ? "your personal flows" : "the built-in examples";
    throw Object.assign(new Error(`${workflowName(flowId)} is installed from project ${from}, and this "${flowId}" comes from ${what}. Installing would replace the other project's flow; rename one of them, or ${FORCE}.`), { status: 409 });
  }
  return `Replaced ${workflowName(flowId)} installed from project ${from}.`;
}

/** Replacing an installed flow retires its open T3 runs, so that is refused while it has any, or while T3 cannot say. */
async function refuseOverOpenRuns(flow: Flow, check: OpenRunsCheck) {
  const refuse = (message: string) => {
    throw Object.assign(new Error(message), { status: 409 });
  };
  if (check.reachable && !(await check.reachable()))
    refuse(`T3 is not answering, so Flows cannot check ${flow.name} for open runs, which installing the changed flow would retire. Try again when T3 answers, or ${FORCE}.`);
  const open = (await check.list()).filter((r) => r.source === "t3" && r.run.workflow === workflowName(flow.id) && isOpenRun(r.run.status));
  const about = open.map(({ run, input }) => `"${(input && aboutRun(flow, input)) || run.title}"`).join(", ");
  if (open.length === 1) refuse(`${flow.name} has an open run on T3 (${about}). Installing the changed flow would retire it. Wait for it to end, or ${FORCE}.`);
  if (open.length > 1) refuse(`${flow.name} has ${open.length} open runs on T3 (${about}). Installing the changed flow would retire them. Wait for them to end, or ${FORCE}.`);
}
