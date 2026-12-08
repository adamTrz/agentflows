// What the editor route shows for a flow id the library doesn't have. A flow file that fails
// structural validation (duplicate node ids, a broken edge) is left out of the library, so its
// editor link would otherwise render nothing (#257). This module stays free of React so the
// tests can load it under `node --test`.
import type { InvalidFlow } from "../../src/compiler/compile.ts";

/** A problem in plain words, and the issue code and JSON path, which the page keeps behind a details toggle. */
export type Problem = { message: string; detail: string };

export type MissingFlow =
  | { kind: "invalid"; id: string; files: { file: string; problems: Problem[] }[] }
  | { kind: "unknown"; id: string };

/** Why the flow `id` can't be opened: the files with that id that did not load, or none. */
export function missingFlow(id: string, invalid: readonly InvalidFlow[]): MissingFlow {
  const files = invalid
    .filter((f) => f.id === id)
    .map((f) => ({ file: f.file, problems: f.issues.map((i) => ({ message: i.message, detail: i.path ? `${i.code} at ${i.path}` : i.code })) }));
  return files.length ? { kind: "invalid", id, files } : { kind: "unknown", id };
}
