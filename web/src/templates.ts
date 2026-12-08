// Autocomplete for `{{…}}` placeholders in a step's text fields (#170). Pure: the inspector asks what to suggest
// at the caret and how to insert the pick. The rules follow the runtime's `render` (src/runtime/interpreter.ts):
// `{{message}}`, `{{input.<id>}}` and `{{nodes.<id>[.exit|.message|.reason]}}`, with a path of [a-zA-Z0-9_.-].
import type { Flow } from "../../src/model/flow.ts";

export type Suggestion = { path: string; detail: string };

// An id `render` can reach: its path is [a-zA-Z0-9_.-] split on dots, so an id with a dot or another character is left as written.
const ID = /^[a-zA-Z0-9_-]+$/;

/** The placeholders a step can use, in order: the incoming message, the flow's inputs, then the steps upstream of it, nearest first. */
export function suggestionsFor(flow: Flow, nodeId: string): Suggestion[] {
  const inputs = flow.inputs.filter((i) => ID.test(i.id)).map((i) => ({ path: `input.${i.id}`, detail: i.description ?? "flow input" }));
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const steps = upstreamOf(flow, nodeId).flatMap((id) => {
    const n = byId.get(id);
    if (!n || n.kind === "end" || !ID.test(id)) return [];
    const fields = n.kind === "human" ? (["message", "exit", "reason"] as const) : (["message", "exit"] as const);
    return fields.map((f) => ({ path: `nodes.${id}.${f}`, detail: `${n.name}: ${FIELD_DETAIL[f]}` }));
  });
  return [{ path: "message", detail: "the message this step receives" }, ...inputs, ...steps];
}

const FIELD_DETAIL = { message: "its message", exit: "the exit it took", reason: "the reason given with the answer" };

/** The steps a run can pass through before reaching `nodeId`, nearest first. A step on a loop through `nodeId` counts, itself included. */
export function upstreamOf(flow: Flow, nodeId: string): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  let frontier = [nodeId];
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier)
      for (const e of flow.edges)
        if (e.to === id && !seen.has(e.from)) {
          seen.add(e.from);
          order.push(e.from);
          next.push(e.from);
        }
    frontier = next;
  }
  return order;
}

/** The open `{{` the caret sits in, if any: where it starts and what has been typed after it. */
export function openPlaceholder(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf("{{");
  if (from < 0) return null;
  const typed = before.slice(from + 2);
  if (!/^\s*[a-zA-Z0-9_.-]*$/.test(typed)) return null;
  return { from, query: typed.trim() };
}

/** The suggestions that match what has been typed: paths that start with it first, then ones that contain it. */
export function matching(all: Suggestion[], query: string): Suggestion[] {
  const q = query.toLowerCase();
  if (!q) return all;
  const starts = all.filter((s) => s.path.toLowerCase().startsWith(q));
  const contains = all.filter((s) => !starts.includes(s) && (s.path.toLowerCase().includes(q) || s.detail.toLowerCase().includes(q)));
  return [...starts, ...contains];
}

/**
 * The text with the open placeholder at `from` replaced by the full pick, and the caret after it. A command field
 * inserts `{{x|sh}}`, so the value reaches the shell as one quoted word, as validation asks (bare_placeholder).
 * A `}}` already right after the caret is taken over, so the field doesn't end up with `}}}}`.
 */
export function insert(text: string, from: number, caret: number, path: string, shell = false): { text: string; caret: number } {
  const placeholder = `{{${path}${shell ? "|sh" : ""}}}`;
  const rest = text.slice(caret);
  const closed = rest.match(/^[a-zA-Z0-9_.-]*\s*(\|\s*(sh|raw)\s*)?\}\}/);
  const after = closed ? rest.slice(closed[0].length) : rest;
  return { text: text.slice(0, from) + placeholder + after, caret: from + placeholder.length };
}
