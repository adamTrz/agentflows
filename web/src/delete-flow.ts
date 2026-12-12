// What the flow list and the editor offer for deleting a flow, and what its confirmation says (#393). Components only render these.
import type { FlowSource } from "../../src/model/flow.ts";
import type { DeleteCheck } from "../../src/save-flow.ts";

export type { DeleteCheck };

/**
 * The delete action a flow offers, or null: a built-in flow has none, and a personal copy of a built-in flow goes back
 * to the built-in instead of being deleted.
 */
export function deleteLabel(source: FlowSource | undefined, overridesBuiltIn: boolean): string | null {
  if (source !== "personal" && source !== "project") return null;
  return source === "personal" && overridesBuiltIn ? "Go back to the built-in…" : "Delete…";
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What the confirmation shows for `check`: its title, what it removes, a warning about subflow users, why it is refused, and its button. */
export function deleteDialog(check: DeleteCheck): { title: string; text: string; warning: string | null; refusal: string | null; confirm: string } {
  const revert = check.action === "revert";
  const where = check.source === "project" ? "the project's .agentflows/flows" : "your flows";
  const users = check.usedBy.map((f) => f.name).join(", ");
  const n = check.openRuns.length;
  return {
    title: revert ? `Go back to the built-in ${check.name}?` : `Delete ${check.name}?`,
    text: revert ? `This removes your copy of ${check.name} from your flows, and the built-in flow takes its place.` : `This removes ${check.name} from ${where}. It can't be undone in Flows.`,
    warning: check.usedBy.length ? `${users} ${plural(check.usedBy.length, "uses", "use")} this flow as a subflow, and won't be ready to run without it.` : null,
    refusal: n ? `${plural(n, "An open run uses", `${n} open runs use`)} this flow: ${check.openRuns.map((r) => `"${r.title}"`).join(", ")}. Wait for ${plural(n, "it", "them")} to end, or cancel ${plural(n, "it", "them")}, first.` : null,
    confirm: revert ? "Go back to the built-in" : "Delete",
  };
}
