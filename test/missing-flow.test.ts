import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLibrary } from "../src/compiler/compile.ts";
import { missingFlow } from "../web/src/missingFlow.ts";

const dupIds = {
  format: "agentflows/v1",
  id: "dup-ids",
  name: "Dup ids",
  version: 1,
  inputs: [],
  start: ["a"],
  nodes: [
    { id: "a", kind: "end", name: "Done" },
    { id: "a", kind: "end", name: "Done again" },
  ],
  edges: [],
};

test("opening a flow whose file repeats a node id says which file and which id, instead of a blank editor (#257)", () => {
  const dir = mkdtempSync(join(tmpdir(), "missing-flow-"));
  const file = join(dir, "dup-ids.flow.json");
  writeFileSync(file, JSON.stringify(dupIds));
  const library = loadLibrary([{ dir, source: "personal" }]);
  assert.equal(library.has("dup-ids"), false, "the library leaves the file out");
  assert.deepEqual(missingFlow("dup-ids", library.invalid), {
    kind: "invalid",
    id: "dup-ids",
    files: [{ file, problems: [{ message: 'node id "a" is used twice.', detail: "duplicate_node_id at nodes[1].id" }] }],
  });
});

test("an id no flow file has is reported as unknown", () => {
  assert.deepEqual(missingFlow("gone", []), { kind: "unknown", id: "gone" });
});
