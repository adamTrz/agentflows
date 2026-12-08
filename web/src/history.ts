// Undo and redo for the flow editor. Pure: the editor keeps a History in state and
// passes every edit through `record`. History lives per open flow and is never saved.
import type { Flow } from "../../src/model/flow.ts";

export const HISTORY_CAP = 100;
// Edits with the same key closer together than this collapse into one undo step,
// so a drag or a burst of typing undoes as a whole.
export const COALESCE_MS = 1000;

export type History<T> = {
  past: T[];
  present: T;
  future: T[];
  key?: string;
  at?: number;
};

export const start = <T>(present: T): History<T> => ({ past: [], present, future: [] });

export const record = <T>(h: History<T>, next: T, opts: { key?: string; at: number; cap?: number }): History<T> => {
  if (next === h.present) return h;
  const merge = opts.key !== undefined && opts.key === h.key && h.at !== undefined && opts.at - h.at < COALESCE_MS && h.past.length > 0;
  const past = merge ? h.past : [...h.past, h.present].slice(-(opts.cap ?? HISTORY_CAP));
  return { past, present: next, future: [], key: opts.key, at: opts.at };
};

// Swaps the present without a history step, for changes that come back from the server.
export const replace = <T>(h: History<T>, present: T): History<T> => ({ ...h, present, key: undefined });

export const canUndo = (h: History<unknown>) => h.past.length > 0;
export const canRedo = (h: History<unknown>) => h.future.length > 0;

export const undo = <T>(h: History<T>): History<T> =>
  canUndo(h) ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h;

export const redo = <T>(h: History<T>): History<T> =>
  canRedo(h) ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h;

// The coalescing key for an edit: moves of the same nodes share one, and so do edits
// to the same fields of one node or of the flow. Adds, deletes, wiring, toggles and
// edits that touch the flow and its nodes at once (Auto-arrange) get none.
export const editKey = (prev: Flow, next: Flow): string | undefined => {
  if (prev.nodes.length !== next.nodes.length || prev.edges !== next.edges || prev.start !== next.start) return undefined;
  const flowKeys = changedKeys(prev, next).filter((k) => k !== "nodes");
  if (!flowKeys.length) return nodesKey(prev, next);
  if (prev.nodes !== next.nodes) return undefined;
  if (flowKeys.length === 1 && flowKeys[0] === "startPosition") return "move:start";
  return isToggle(prev, next, flowKeys) ? undefined : `flow:${flowKeys.join(",")}`;
};

const nodesKey = (prev: Flow, next: Flow): string | undefined => {
  const changed = next.nodes.flatMap((n, i) => (n === prev.nodes[i] ? [] : [{ before: prev.nodes[i], after: n }]));
  if (!changed.length || changed.some((c) => c.before.id !== c.after.id)) return undefined;
  const keys = changed.map((c) => changedKeys(c.before, c.after));
  if (keys.every((k) => k.length === 1 && k[0] === "position")) return `move:${changed.map((c) => c.after.id).join(",")}`;
  if (changed.length !== 1 || isToggle(changed[0].before, changed[0].after, keys[0])) return undefined;
  return `node:${changed[0].after.id}:${keys[0].join(",")}`;
};

const changedKeys = (before: object, after: object): string[] => {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  return unionKeys(a, b).filter((k) => a[k] !== b[k]).sort();
};

const unionKeys = (a: object, b: object): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])];

// A checkbox flip anywhere in the changed fields, including ones nested in an object
// (a node's workspace) or an array (the flow's inputs), at the same path before and
// after (array items compare by index): merging two of them could fold an edit and
// its reversal into a no-op step.
const isToggle = (before: object, after: object, keys: string[]) =>
  keys.some((k) => flipsBoolean((before as Record<string, unknown>)[k], (after as Record<string, unknown>)[k]));

const flipsBoolean = (a: unknown, b: unknown): boolean => {
  if (a === b) return false;
  if (typeof a === "boolean" || typeof b === "boolean") return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return unionKeys(x, y).some((k) => flipsBoolean(x[k], y[k]));
};

// Which history action a key press asks for. Text fields keep their own undo.
export type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; target: unknown };

export const historyShortcut = (e: KeyLike): "undo" | "redo" | null => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || isTextTarget(e.target)) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && e.ctrlKey && !e.metaKey && !e.shiftKey) return "redo";
  return null;
};

const isTextTarget = (t: unknown): boolean => {
  if (!t || typeof t !== "object") return false;
  const el = t as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes((el.type ?? "text").toLowerCase());
};
