// What the editor route shows for a flow id the library doesn't have. A flow file that fails
// structural validation (duplicate node ids, a broken edge) is left out of the library, so its
// editor link would otherwise render nothing (#257). This module stays free of React so the
// tests can load it under `node --test`.
import type { InvalidFlow } from "../../src/compiler/compile.ts";

export type MissingFlow =
  | { kind: "invalid"; id: string; files: { file: string; problems: string[] }[] }
  | { kind: "unknown"; id: string };

/** Why the flow `id` can't be opened: the files with that id that did not load, or none. */
export function missingFlow(id: string, invalid: readonly InvalidFlow[]): MissingFlow {
  const files = invalid
    .filter((f) => f.id === id)
    .map((f) => ({ file: f.file, problems: f.issues.map((i) => `${i.code}${i.path ? ` at ${i.path}` : ""}: ${i.message}`) }));
  return files.length ? { kind: "invalid", id, files } : { kind: "unknown", id };
}
