// Writing a flow file into a layer: the editor's saves, an install that raises a flow's version, and deleting one (#393).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { flowIdOf, loadLibrary, type Library } from "./compiler/compile.ts";
import type { Flow, FlowSource } from "./model/flow.ts";
import { isOpenRun } from "./model/run.ts";
import { flowLayers, projectFolder, projectRoot, type Home } from "./home.ts";

/** Where a save to a layer goes. Built-in flows live in the package, which is never written to. */
export function layerDir(home: Home, target: FlowSource, project: string | null) {
  if (target === "project") {
    if (!project) throw Object.assign(new Error("Choose a project first; there is no project to save the flow in."), { status: 400 });
    return join(projectFolder(projectRoot(project)), "flows");
  }
  return home.flowsDir;
}

/** Writes `flow` to its file in the `target` layer and returns the file; refuses (409) where the write would lose or hide a file. */
export function saveFlow(home: Home, flow: Flow, target: FlowSource, project: string | null) {
  const dir = layerDir(home, target, project);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${flow.id}.flow.json`);
  // A broken file at the target holds the user's own edits (#260, #266): refuse rather than overwrite it, whatever
  // stands behind it. That refusal comes first, since it names the file the save would actually change.
  const invalid = loadLibrary(flowLayers(home, project)).invalid;
  if (invalid.some((f) => f.file === file))
    throw Object.assign(new Error(`${file} doesn't load, so it would be overwritten. Fix or delete that file first.`), { status: 409, file });
  // A broken file with this id that loads after the target, in the same folder, drops it on the next load
  // (`loadLibrary` reads names in sorted order): refuse rather than save a flow that disappears. One read before it hides nothing.
  const hider = invalid.find((f) => f.id === flow.id && dirname(f.file) === dir && basename(f.file) > basename(file));
  if (hider)
    throw Object.assign(new Error(`${hider.file} has the id "${flow.id}" but doesn't load, so the flow saved at ${file} is dropped when it is read. Fix or delete ${hider.file} first.`), { status: 409, file: hider.file });
  writeFileSync(file, JSON.stringify(flow, null, 2) + "\n");
  return file;
}

/** A run as the delete check reads it: the run list's entries carry it. */
export type ListedFlowRun = { run: { runId: string; workflow: string; title: string; status: string } };

/** What deleting a flow would do, for the confirmation: the file it removes, and what stands in the way or depends on it. */
export type DeleteCheck = {
  id: string;
  name: string;
  source: "personal" | "project";
  /** The file the delete removes. */
  file: string;
  /** `revert` removes a personal copy of a built-in flow, and the built-in takes the id back. */
  action: "delete" | "revert";
  /** The flows in the library that call this one as a subflow, and would lose it. Empty for a revert: the built-in stands in. */
  usedBy: { id: string; name: string }[];
  /** Open runs of this flow, or of a flow that calls it as a subflow: a delete is refused while there are any. */
  openRuns: { runId: string; flowId: string; title: string }[];
};

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The flows that call `id` as a subflow, directly or through other subflows. */
function callersOf(lib: Library, id: string) {
  const found = new Set<string>();
  const visit = (target: string) => {
    for (const f of lib.values())
      if (!found.has(f.id) && f.nodes.some((n) => n.kind === "subflow" && n.flow === target)) {
        found.add(f.id);
        visit(f.id);
      }
  };
  visit(id);
  return found;
}

/**
 * What deleting `id` from `project`'s library would do. Refuses (an Error with `status`) an id that isn't a plain flow
 * id (400), a flow the library lacks (404) and a built-in flow (409), which lives in the package and is never written to.
 */
export function deleteCheck(home: Home, id: string, project: string | null, runs: ListedFlowRun[]): DeleteCheck {
  if (!/^[a-z0-9-]+$/.test(id)) throw refuse(400, `"${id}" is not a flow id.`);
  const layers = flowLayers(home, project);
  const lib = loadLibrary(layers);
  const flow = lib.get(id);
  const source = lib.sourceOf(id);
  const file = lib.fileOf(id);
  if (!flow || !source || !file) throw refuse(404, `No flow "${id}".`);
  if (source === "built-in") throw refuse(409, `${flow.name} is a built-in flow; it ships with agentflows and can't be deleted.`);
  // The file must be the one in its own layer's folder, never anything a path could reach outside it.
  if (dirname(file) !== layerDir(home, source, project)) throw refuse(409, `${file} is not in the ${source} flows folder, so Flows won't delete it.`);
  const action = source === "personal" && loadLibrary(layers.filter((l) => l.source === "built-in")).has(id) ? "revert" : "delete";
  const callers = callersOf(lib, id);
  const usedBy = action === "revert" ? [] : [...callers].map((c) => ({ id: c, name: lib.get(c)!.name }));
  // A revert changes the flow under its runs as much as a delete does, so open runs hold both.
  const touched = new Set([id, ...callers]);
  const openRuns = runs
    .filter(({ run }) => isOpenRun(run.status) && touched.has(flowIdOf(run.workflow)))
    .map(({ run }) => ({ runId: run.runId, flowId: flowIdOf(run.workflow), title: run.title }));
  return { id, name: flow.name, source, file, action, usedBy, openRuns };
}

/** Removes the flow's file from its layer, as `deleteCheck` describes it; refuses (409) while open runs use the flow. */
export function deleteFlow(home: Home, id: string, project: string | null, runs: ListedFlowRun[]): DeleteCheck {
  const check = deleteCheck(home, id, project, runs);
  const n = check.openRuns.length;
  if (n) {
    const about = check.openRuns.map((r) => `"${r.title}" (${r.runId})`).join(", ");
    const them = n === 1 ? "it" : "them";
    throw refuse(409, `${check.name} is used by ${n === 1 ? "an open run" : `${n} open runs`}: ${about}. Wait for ${them} to end, or cancel ${them}, then delete the flow.`);
  }
  rmSync(check.file);
  return check;
}
