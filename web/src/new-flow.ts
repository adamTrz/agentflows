// The "+ New flow" form on the home page: the id it will use, whether that id is free, and the create itself.
import type { Flow, FlowSource } from "../../src/model/flow.ts";
import type { FlowLibrary } from "./api.ts";
import type { SaveTarget } from "./layers.ts";

/** What the form reads from the library: which ids are taken, by loaded or broken files. */
type Ids = Pick<FlowLibrary, "sources" | "invalid">;

/** The id a typed name becomes: lower case, runs of anything but a-z, 0-9 and "-" turned into one dash, no dash at either end (#207). */
export const cleanFlowId = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");

/** Why the id can't be used for a new flow, or null when it is free: any flow file that has it, loaded or broken, would be overwritten or hidden (#206). */
export function takenNote(id: string, lib: Ids): string | null {
  if (!id) return null;
  const source = lib.sources[id] ?? lib.invalid.findLast((f) => f.id === id)?.source;
  return source ? `A ${source} flow already uses "${id}". Pick another id.` : null;
}

/** What the create button says when it is off, or null when it is on. */
export function createHint(id: string, lib: Ids): string | null {
  if (!id) return "Type an id";
  return takenNote(id, lib);
}

/** The empty flow "+ New flow" makes. */
export const emptyFlow = (id: string): Flow => ({ format: "agentflows/v1", id, name: id, version: 1, inputs: [{ id: "project", required: true }], project: "{{input.project}}", start: [], nodes: [], edges: [] });

type Save = (flow: Flow, to: SaveTarget, opts: { create: true }) => Promise<{ flow: Flow; source: FlowSource }>;

/** Saves a new empty flow; a refusal or a network error comes back as the message to show, never as a throw (#205). */
export async function createFlow(id: string, target: SaveTarget, save: Save): Promise<{ ok: true; flow: Flow; source: FlowSource } | { ok: false; error: string }> {
  try {
    const saved = await save(emptyFlow(id), target, { create: true });
    return { ok: true, ...saved };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message ? e.message : "Could not create the flow." };
  }
}
