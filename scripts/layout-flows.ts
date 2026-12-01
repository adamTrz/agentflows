// Writes ELK positions into every flow file that has a node without one, so canvases open laid out.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadLibrary } from "../src/compiler/compile.ts";
import { autoLayout } from "../web/src/layout.ts";

const dir = join(import.meta.dirname, "..", "flows");
const library = loadLibrary(dir);
for (const flow of library.values()) {
  if (flow.nodes.every((n) => n.position) && !process.argv.includes("--all")) continue;
  const laid = await autoLayout(flow, library);
  const file = join(dir, `${flow.id}.flow.json`);
  const original = JSON.parse(readFileSync(file, "utf8"));
  original.startPosition = laid.startPosition;
  for (const node of original.nodes) node.position = laid.nodes.find((n) => n.id === node.id)!.position;
  writeFileSync(file, JSON.stringify(original, null, 2) + "\n");
  console.log(`laid out ${flow.id}`);
}
