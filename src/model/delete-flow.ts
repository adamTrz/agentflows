// What deleting a flow does and why it is refused (#393). Free of node imports, so serve's 409 and the editor's
// confirmation say the same sentence.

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

/** Why the delete is refused, or null when no open run uses the flow. */
export function openRunsRefusal(check: Pick<DeleteCheck, "name" | "openRuns">): string | null {
  const n = check.openRuns.length;
  if (!n) return null;
  const about = check.openRuns.map((r) => `"${r.title}" (${r.runId})`).join(", ");
  const them = n === 1 ? "it" : "them";
  return `${check.name} is used by ${n === 1 ? "an open run" : `${n} open runs`}: ${about}. Wait for ${them} to end, or cancel ${them}, then delete the flow.`;
}
