// What the editor route shows for a flow id the library doesn't have. A flow file that fails
// structural validation (duplicate node ids, a broken edge) is left out of the library, so its
// editor link would otherwise render nothing (#257). This module stays free of React so the
// tests can load it under `node --test`.
import type { InvalidFlow } from "../../src/compiler/compile.ts";
import type { Issue } from "../../src/model/validate.ts";
import { overrideParts, type WarningPart } from "../../src/model/override.ts";
import type { ShownError } from "./request-error.ts";

/** A problem in plain words, and the issue code and JSON path, which the page keeps behind a details toggle. */
export type Problem = { message: string; detail: string };

const problemsOf = (issues: readonly Issue[]): Problem[] => issues.map((i) => ({ message: i.message, detail: i.path ? `${i.code} at ${i.path}` : i.code }));

export type MissingFlow =
  | { kind: "invalid"; id: string; files: { file: string; problems: Problem[] }[] }
  | { kind: "unknown"; id: string };

/** Why the flow `id` can't be opened: the files with that id that did not load, or none. */
export function missingFlow(id: string, invalid: readonly InvalidFlow[]): MissingFlow {
  const files = invalid
    .filter((f) => f.id === id)
    .map((f) => ({ file: f.file, problems: problemsOf(f.issues) }));
  return files.length ? { kind: "invalid", id, files } : { kind: "unknown", id };
}

/**
 * The outcome of the latest flow-list load, which alone decides what the route shows for a flow
 * id the library doesn't have. Each load takes a number; an older load that answers after a newer
 * one started is ignored, so a stale success or failure can't outrank the latest one.
 */
export type LatestLoad =
  | { seq: number; state: "pending" }
  | { seq: number; state: "ok"; invalid: readonly InvalidFlow[] }
  | { seq: number; state: "failed"; error: ShownError };

export const noLoad: LatestLoad = { seq: 0, state: "pending" };

/** A new load starts: nothing is said until it answers. */
export const startLoad = (l: LatestLoad): LatestLoad => ({ seq: l.seq + 1, state: "pending" });

/** Load `seq` answered; ignored unless it is still the latest. */
export function settleLoad(l: LatestLoad, seq: number, outcome: { invalid: readonly InvalidFlow[] } | { error: ShownError }): LatestLoad {
  if (seq !== l.seq) return l;
  return "error" in outcome ? { seq, state: "failed", error: outcome.error } : { seq, state: "ok", invalid: outcome.invalid };
}

/** What the editor route shows for `id` when the library lacks it: nothing yet, a failed load, or why. */
export function noFlowView(id: string, l: LatestLoad): null | { kind: "failed"; error: ShownError } | MissingFlow {
  if (l.state === "pending") return null;
  if (l.state === "failed") return { kind: "failed", error: l.error };
  return missingFlow(id, l.invalid);
}

/** A broken file that would have overridden the open flow, the file in effect instead, and the shared warning (#260). */
export type BrokenOverride = { file: string; warning: WarningPart[]; problems: Problem[] };

/** The broken files of `id` that a lower-layer flow stands in for, so the editor can say which file it has open. */
export function brokenOverrides(id: string, invalid: readonly InvalidFlow[]): BrokenOverride[] {
  return invalid.flatMap((f) =>
    f.id === id && f.inEffect
      ? [{ file: f.file, warning: overrideParts(f, f.inEffect), problems: problemsOf(f.issues) }]
      : [],
  );
}
