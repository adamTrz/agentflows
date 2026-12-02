import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compileFlow, loadLibrary } from "../src/compiler/compile.ts";

const root = new URL("..", import.meta.url).pathname;

// The hash covers the whole generated body, so a changed hash means changed T3 output, which `install` treats as a
// changed flow. Update test/fixtures/t3-hashes.json only when that is the intent.
test("T3 compile output of every shipped flow matches its golden hash", () => {
  const library = loadLibrary(join(root, "flows"));
  const golden: Record<string, string> = JSON.parse(readFileSync(join(root, "test/fixtures/t3-hashes.json"), "utf8"));
  assert.deepEqual(Object.fromEntries([...library.keys()].map((id) => [id, compileFlow(id, library).hash])), golden);
});
