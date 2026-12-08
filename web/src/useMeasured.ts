import type { Node, NodeChange } from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";
import { liveSizes, recordSizes, withSizes, type Sizes } from "./measured.ts";

/** The nodes with their measured sizes (see measured.ts), and the change handler that records them. */
export function useMeasured<N extends Node>(nodes: N[]): [N[], (changes: NodeChange[]) => void] {
  const [sizes, setSizes] = useState<Sizes>(() => new Map());
  // Drop the sizes of ids that left the flow in the same render, before a new block can take one.
  const live = liveSizes(sizes, nodes);
  if (live !== sizes) setSizes(live);
  const keepSizes = useCallback((changes: NodeChange[]) => setSizes((s) => recordSizes(s, changes)), []);
  return [useMemo(() => withSizes(nodes, live), [nodes, live]), keepSizes];
}
