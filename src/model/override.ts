// The warning for a broken flow file that a lower-layer flow stands in for (#260). Free of node imports, so the CLI
// and the editor say the same sentence.
import type { FlowSource } from "./flow.ts";

export type InEffect = { source: FlowSource; file: string };

/** Names the broken file and the file used in its place. */
export const overrideWarning = (broken: { id: string; file: string; source: FlowSource }, inEffect: InEffect) =>
  `${broken.file} (${broken.source}) doesn't load, so the ${inEffect.source} flow "${broken.id}" from ${inEffect.file} is used instead. Fix that file to use your version.`;
