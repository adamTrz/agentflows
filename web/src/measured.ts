// The canvases rebuild their React Flow nodes from the flow on every change. A node without
// `measured` counts as new to React Flow: it hides the node, observes it again and measures it,
// on every keystroke and every frame of a drag. Measuring inside a ResizeObserver callback
// while the next change re-observes the nodes is what logs "ResizeObserver loop completed with
// undelivered notifications" (#241). So the canvases keep the sizes React Flow reports and put
// them back on the rebuilt nodes.
//
// A node passed with `measured` also keeps React Flow's cached handle bounds, which it reads
// again only when the size changes. So a kept size is tied to the node's handle ids, in order:
// when they change (an exit renamed, a subflow switched) the size is dropped for that rebuild and
// React Flow measures the node and its handles again.
//
// The pieces: `recordSizes` stores each size React Flow reports, `liveSizes` drops the sizes of
// ids no longer on the canvas and of nodes whose handles changed, and `withSizes` puts the sizes
// on the nodes. `useMeasured` (useMeasured.ts) runs them: it prunes with `liveSizes` in the same
// render the nodes change, before `withSizes`, so a stale size never reaches a rebuilt node.
// This module stays free of React (type imports only) so the tests can load it under
// `node --test`.
import type { Node, NodeChange } from "@xyflow/react";

export type Size = { width: number; height: number };
export type Sizes = ReadonlyMap<string, Size>;
/** The kept sizes, and the handle ids each node had when last rendered. */
export type Measured = { sizes: Sizes; handles: ReadonlyMap<string, string> };

export const noneMeasured: Measured = { sizes: new Map(), handles: new Map() };

/** A node's source handle ids, in order: a flow block's exits (choices, endings). */
export function handlesOf(node: Node): string {
  const exits = (node.data as { exits?: readonly { id: string }[] }).exits;
  return exits ? exits.map((x) => x.id).join("\n") : "";
}

/** The state after these changes; the same object when none of them changes a size. */
export function recordSizes(m: Measured, changes: NodeChange[]): Measured {
  let next: Map<string, Size> | undefined;
  for (const c of changes) {
    if (c.type === "dimensions" && c.dimensions) {
      const was = (next ?? m.sizes).get(c.id);
      if (was?.width === c.dimensions.width && was.height === c.dimensions.height) continue;
      (next ??= new Map(m.sizes)).set(c.id, { width: c.dimensions.width, height: c.dimensions.height });
    }
  }
  return next ? { ...m, sizes: next } : m;
}

/**
 * The state for these nodes: sizes are kept only for ids still on the canvas whose handle ids
 * are the same as last render, and the handle ids are updated. The same object when nothing
 * changed. A deleted or renamed block's size, or one whose handles changed, is dropped only
 * here, so the caller must prune before `withSizes` runs, as `useMeasured` does.
 */
export function liveSizes(m: Measured, nodes: readonly Node[]): Measured {
  let sizes: Map<string, Size> | undefined;
  let handlesChanged = false;
  const handles = new Map<string, string>();
  for (const n of nodes) {
    // A flow file can repeat a node id (#257). Only the first node with an id counts, so the
    // state settles instead of changing on every render.
    if (handles.has(n.id)) continue;
    const now = handlesOf(n);
    handles.set(n.id, now);
    if (m.handles.get(n.id) === now) continue;
    handlesChanged = true;
    if (m.sizes.has(n.id)) (sizes ??= new Map(m.sizes)).delete(n.id);
  }
  if (handles.size !== m.handles.size) handlesChanged = true;
  for (const id of m.sizes.keys()) if (!handles.has(id)) (sizes ??= new Map(m.sizes)).delete(id);
  if (!sizes && !handlesChanged) return m;
  return { sizes: sizes ?? m.sizes, handles: handlesChanged ? handles : m.handles };
}

export function withSizes<N extends Node>(nodes: N[], sizes: Sizes): N[] {
  return nodes.map((n) => {
    const size = sizes.get(n.id);
    return size ? { ...n, measured: size } : n;
  });
}
