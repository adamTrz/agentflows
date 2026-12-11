// Writing a flow file into a layer: the editor's saves, and an install that raises a flow's version.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { loadLibrary } from "./compiler/compile.ts";
import type { Flow, FlowSource } from "./model/flow.ts";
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
