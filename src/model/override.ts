// The warning for a broken flow file that a lower-layer flow stands in for (#260). Free of node imports, so the CLI
// and the editor say the same sentence; the editor sets the path parts in the monospace font.
import type { FlowSource } from "./flow.ts";

export type InEffect = { source: FlowSource; file: string };

/** A run of plain words, or a file path, which the editor renders as code. */
export type WarningPart = { text: string } | { path: string };

/** The warning as parts: the broken file, the file used in its place, and the words around them. */
export const overrideParts = (broken: { id: string; file: string; source: FlowSource }, inEffect: InEffect): WarningPart[] => [
  { path: broken.file },
  { text: ` (${broken.source}) doesn't load, so the ${inEffect.source} flow "${broken.id}" from ` },
  { path: inEffect.file },
  { text: " is used instead. Fix that file to use your version." },
];

/** The same warning as one line of text, for the CLI. */
export const overrideWarning = (broken: { id: string; file: string; source: FlowSource }, inEffect: InEffect) =>
  overrideParts(broken, inEffect)
    .map((p) => ("path" in p ? p.path : p.text))
    .join("");
