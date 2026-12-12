// What the flow list and the editor offer for deleting a flow, and what its confirmation says (#393). Components only render these.
import type { Flow, FlowSource } from "../../src/model/flow.ts";
import { openRunsRefusal, type DeleteCheck } from "../../src/model/delete-flow.ts";
import type { FlowLibrary } from "./api.ts";

export type { DeleteCheck };

/**
 * The library after a save: the flow, its layer, and whether it is now a personal copy of a built-in flow, which serve's
 * answer says, so the editor's delete reads "Go back to the built-in…" right after the save that made the copy.
 */
export function withSaved(lib: FlowLibrary, flow: Flow, source: FlowSource, overridesBuiltIn: boolean): FlowLibrary {
  const others = lib.overridesBuiltIn.filter((id) => id !== flow.id);
  return {
    ...lib,
    flows: lib.flows.some((x) => x.id === flow.id) ? lib.flows.map((x) => (x.id === flow.id ? flow : x)) : [...lib.flows, flow],
    sources: { ...lib.sources, [flow.id]: source },
    overridesBuiltIn: overridesBuiltIn ? [...others, flow.id] : others,
  };
}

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
  return {
    title: revert ? `Go back to the built-in ${check.name}?` : `Delete ${check.name}?`,
    text: revert ? `This removes your copy of ${check.name} from your flows, and the built-in flow takes its place.` : `This removes ${check.name} from ${where}. It can't be undone in Flows.`,
    warning: check.usedBy.length ? `${users} ${plural(check.usedBy.length, "uses", "use")} this flow as a subflow, and won't be ready to run without it.` : null,
    // The same sentence serve refuses the delete with.
    refusal: openRunsRefusal(check),
    confirm: revert ? "Go back to the built-in" : "Delete",
  };
}
