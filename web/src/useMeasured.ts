import type { Node, NodeChange } from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";
import { liveSizes, noneMeasured, recordSizes, withSizes, type Measured } from "./measured.ts";

/** The nodes with their measured sizes (see measured.ts), and the change handler that records them. */
export function useMeasured<N extends Node>(nodes: N[]): [N[], (changes: NodeChange[]) => void] {
  const [measured, setMeasured] = useState<Measured>(noneMeasured);
  // In the same render the nodes change, drop the sizes of ids that left the canvas and of
  // nodes whose handles changed, before a rebuilt node can get one.
  const live = liveSizes(measured, nodes);
  if (live !== measured) setMeasured(live);
  const keepSizes = useCallback((changes: NodeChange[]) => setMeasured((m) => recordSizes(m, changes)), []);
  const sizes = live.sizes;
  return [useMemo(() => withSizes(nodes, sizes), [nodes, sizes]), keepSizes];
}
