// What the editor shows about a flow's layer and where a save goes. Components only render these.
import type { Flow, FlowSource } from "../../src/model/flow.ts";

export type SaveTarget = "project" | "personal";

const folderName = (path: string) => path.split("/").pop();

/**
 * Where a save goes unless the author picks: a project flow or a new flow to the active project, a personal flow
 * stays personal, and an edited built-in becomes your own copy (D-pp-4). A repo is only written when the flow is
 * already there or the author picks it.
 */
export const defaultTarget = (project: string | null, source: FlowSource | undefined): SaveTarget =>
  project && (source === "project" || source === undefined) ? "project" : "personal";

/** The badge on a flow: which layer it comes from, in words. */
export function sourceBadge(source: FlowSource | undefined, project: string | null): { label: string; title: string } | null {
  if (source === "built-in") return { label: "built-in", title: "An example that ships with agentflows. Saving it makes your own copy." };
  if (source === "personal") return { label: "personal", title: "One of your own flows, in your agentflows data folder." };
  if (source === "project") return { label: "project", title: `Committed in ${project ? folderName(project) : "the project"}'s .agentflows/flows, shared with whoever clones it.` };
  return null;
}

/** What saving to `target` does that the author might not expect, or null when nothing. */
export function saveNote(source: FlowSource | undefined, target: SaveTarget, project: string | null): { text: string; warning: boolean } | null {
  if (source === "project" && target === "personal")
    return { text: `The project copy still wins in ${project ? folderName(project) : "this project"}, so your personal copy will not show there.`, warning: true };
  if (source === "built-in" && target === "personal") return { text: "Saves your own copy; the built-in example stays as shipped.", warning: false };
  if (source !== "project" && target === "project" && project) return { text: `Saves to ${folderName(project)}/.agentflows/flows, which wins over any other copy in that project. Commit it to share it.`, warning: false };
  return null;
}
