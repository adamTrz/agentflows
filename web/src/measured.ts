// The canvases rebuild their React Flow nodes from the flow on every change. A node without
// `measured` counts as new to React Flow: it hides the node, observes it again and measures it,
// on every keystroke and every frame of a drag. Measuring inside a ResizeObserver callback
// while the next change re-observes the nodes is what logs "ResizeObserver loop completed with
// undelivered notifications" (#241). So the canvases keep the sizes React Flow reports and put
// them back on the rebuilt nodes.
import type { Node, NodeChange } from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";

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
    } else if (c.type === "remove" && (next ?? sizes).has(c.id)) {
      (next ??= new Map(sizes)).delete(c.id);
    }
  }
  return next ?? sizes;
}

export function withSizes<N extends Node>(nodes: N[], sizes: Sizes): N[] {
  return nodes.map((n) => {
    const size = sizes.get(n.id);
    return size ? { ...n, measured: size } : n;
  });
}

/** The nodes with their measured sizes, and the change handler that records them. */
export function useMeasured<N extends Node>(nodes: N[]): [N[], (changes: NodeChange[]) => void] {
  const [sizes, setSizes] = useState<Sizes>(() => new Map());
  const record = useCallback((changes: NodeChange[]) => setSizes((s) => recordSizes(s, changes)), []);
  return [useMemo(() => withSizes(nodes, sizes), [nodes, sizes]), record];
}
