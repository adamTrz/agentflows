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

test("shipped flows read a ticket number from the project's tracker, not from Azure Boards alone", () => {
  const library = loadLibrary(join(root, "flows"));
  const readers = [...library.values()].flatMap((flow) => flow.nodes.flatMap((n) => (n.kind === "agent" && n.prompt.includes("az boards work-item show") ? [`${flow.id}/${n.id}`] : [])));
  assert.deepEqual(readers.sort(), ["implement-chain/plan", "investigate-and-decide/investigate", "ticket-to-fix/triage", "two-axis-review/spec", "verify-ticket/verify"]);
  for (const id of readers) {
    const [flow, node] = id.split("/");
    const prompt = (library.get(flow)!.nodes.find((n) => n.id === node) as { prompt: string }).prompt;
    for (const part of ["`tickets.kind` in `.agentflows/project.json`", "`gh issue view <", "`origin` remote", "`#12`"]) assert.ok(prompt.includes(part), `${id} is missing ${part}`);
  }
});
