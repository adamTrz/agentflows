// The canvases rebuild their React Flow nodes from the flow on every change. A node without
// `measured` counts as new to React Flow: it hides the node, observes it again and measures it,
// on every keystroke and every frame of a drag. Measuring inside a ResizeObserver callback
// while the next change re-observes the nodes is what logs "ResizeObserver loop completed with
// undelivered notifications" (#241). So the canvases keep the sizes React Flow reports and put
// them back on the rebuilt nodes. The hook that does it is in useMeasured.ts; this module stays
// free of React (type imports only) so the tests can load it under `node --test`.
import type { Node, NodeChange } from "@xyflow/react";

export type Size = { width: number; height: number };
export type Sizes = ReadonlyMap<string, Size>;

/** The sizes after these changes; the same map when none of them changes a size. */
export function recordSizes(sizes: Sizes, changes: NodeChange[]): Sizes {
  let next: Map<string, Size> | undefined;
  for (const c of changes) {
    if (c.type === "dimensions" && c.dimensions) {
      const was = (next ?? sizes).get(c.id);
      if (was?.width === c.dimensions.width && was.height === c.dimensions.height) continue;
      (next ??= new Map(sizes)).set(c.id, { width: c.dimensions.width, height: c.dimensions.height });
    }
  }
  return next ?? sizes;
}

/**
 * The sizes of these nodes only; the same map when every size still has its node. This is how a
 * size goes when its block is deleted or renamed (a rename sends no `remove` change), so it can't
 * go to the next block that takes that id.
 */
export function liveSizes(sizes: Sizes, nodes: readonly Node[]): Sizes {
  const ids = new Set(nodes.map((n) => n.id));
  let next: Map<string, Size> | undefined;
  for (const id of sizes.keys()) if (!ids.has(id)) (next ??= new Map(sizes)).delete(id);
  return next ?? sizes;
}

export function withSizes<N extends Node>(nodes: N[], sizes: Sizes): N[] {
  return nodes.map((n) => {
    const size = sizes.get(n.id);
    return size ? { ...n, measured: size } : n;
  });
}
