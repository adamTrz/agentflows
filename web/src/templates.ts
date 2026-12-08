// Autocomplete for `{{…}}` placeholders in a step's text fields (#170). Pure: the inspector asks what to suggest
// at the caret and how to insert the pick. The rules follow the runtime's `render` (src/runtime/interpreter.ts):
// `{{message}}`, `{{input.<id>}}` and `{{nodes.<id>[.exit|.message|.reason]}}`, with a path of [a-zA-Z0-9_.-].
import type { Flow } from "../../src/model/flow.ts";

export type Suggestion = { path: string; detail: string };

// An id `render` can reach: its path is [a-zA-Z0-9_.-] split on dots, so an id with a dot or another character is left as written.
const ID = /^[a-zA-Z0-9_-]+$/;
// The characters of a placeholder path, as in `render`.
const PATH_CHARS = "[a-zA-Z0-9_.-]";
const TYPED = new RegExp(`^\\s*${PATH_CHARS}*$`);
const REST_OF_PLACEHOLDER = new RegExp(`^${PATH_CHARS}*\\s*(\\|\\s*(sh|raw)\\s*)?\\}\\}`);

/** How a pick is written: bare, `|sh` (one quoted shell word) or `|raw` (as is, on purpose). */
export type Filter = "sh" | "raw";

/** The placeholders a step can use, in order: the incoming message, the flow's inputs, then the steps upstream of it, nearest first. */
export function suggestionsFor(flow: Flow, nodeId: string): Suggestion[] {
  const inputs = flow.inputs.filter((i) => ID.test(i.id)).map((i) => ({ path: `input.${i.id}`, detail: i.description ?? "flow input" }));
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const steps = upstreamOf(flow, nodeId).flatMap((id) => {
    const n = byId.get(id);
    // An end step can't be upstream (an edge out of one is an unknown_exit); the check just keeps it out of the list.
    if (!n || n.kind === "end" || !ID.test(id)) return [];
    const fields = n.kind === "human" ? (["message", "exit", "reason"] as const) : (["message", "exit"] as const);
    // A step on a loop through itself has a value from its previous visit only.
    const when = id === nodeId ? " (from its previous visit)" : "";
    return fields.map((f) => ({ path: `nodes.${id}.${f}`, detail: `${n.name}: ${FIELD_DETAIL[f]}${when}` }));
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

/** An open `{{` the caret sits in: where it starts and what has been typed after it. */
export type OpenPlaceholder = { from: number; query: string };

/** The open placeholder at the caret, if any. */
export function openPlaceholder(text: string, caret: number): OpenPlaceholder | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf("{{");
  if (from < 0) return null;
  const typed = before.slice(from + 2);
  if (!TYPED.test(typed)) return null;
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

/** What a key does while the field is open at a placeholder. */
export type KeyAction = "next" | "previous" | "pick" | "close" | "none";

/**
 * Enter and Tab pick only once a choice is made: something typed after `{{`, or the highlight moved with the arrows.
 * On a bare `{{` both keys stay the field's, so Enter starts a new line or submits as usual and Tab leaves the field,
 * and focus never gets stuck in it. Shift+Tab never picks. With no list shown, every key is the field's.
 */
export function keyAction(key: { key: string; shiftKey: boolean }, open: { query: string; shown: number; moved: boolean }): KeyAction {
  if (!open.shown) return "none";
  if (key.key === "ArrowDown") return "next";
  if (key.key === "ArrowUp") return "previous";
  if (key.key === "Escape") return "close";
  const chosen = !!open.query || open.moved;
  if (key.key === "Enter") return !key.shiftKey && chosen ? "pick" : "none";
  if (key.key === "Tab") return !key.shiftKey && chosen ? "pick" : "none";
  return "none";
}

/** A pick as it goes into the field. */
export const placeholderText = (path: string, filter?: Filter) => `{{${path}${filter ? `|${filter}` : ""}}}`;

/**
 * The text with the open placeholder from `from` to the caret replaced by the full pick, and the caret after it.
 * A command inserts `{{x|sh}}`, so the value reaches the shell as one quoted word, and a working folder `{{x|raw}}`,
 * since it is a path, not shell code; both are what validation asks for there (bare_placeholder).
 * A `}}` already right after the caret is taken over, so the field doesn't end up with `}}}}`.
 */
export function insert(text: string, at: { from: number; caret: number }, path: string, filter?: Filter): { text: string; caret: number } {
  const placeholder = placeholderText(path, filter);
  const rest = text.slice(at.caret);
  const closed = rest.match(REST_OF_PLACEHOLDER);
  const after = closed ? rest.slice(closed[0].length) : rest;
  return { text: text.slice(0, at.from) + placeholder + after, caret: at.from + placeholder.length };
}

/**
 * A pick into the field as it is now: the placeholder open at the caret is read from the same text the pick edits,
 * so a caret that moved since the list opened never splices out the text in between. Null when no placeholder is
 * open at the caret any more, or text is selected.
 */
export function pickAt(text: string, selection: { start: number; end: number }, path: string, filter?: Filter): { text: string; caret: number } | null {
  if (selection.start !== selection.end) return null;
  const open = openPlaceholder(text, selection.start);
  return open ? insert(text, { from: open.from, caret: selection.start }, path, filter) : null;
}
