import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLibrary } from "../src/compiler/compile.ts";
import { brokenOverrides, missingFlow, noFlowView, noLoad, settleLoad, startLoad } from "../web/src/missingFlow.ts";
import type { InvalidFlow } from "../src/compiler/compile.ts";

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

const broken: InvalidFlow[] = [{ id: "dup-ids", file: "/flows/dup-ids.flow.json", source: "personal", issues: [{ code: "duplicate_node_id", path: "nodes[1].id", message: 'node id "a" is used twice.' }] }];

test("while the latest load is in flight the route says nothing, so a project switch doesn't call a flow missing", () => {
  const ok = settleLoad(startLoad(noLoad), 1, { invalid: broken });
  assert.equal(noFlowView("dup-ids", startLoad(ok)), null);
});

test("only the latest load decides: an older load that answers late is ignored, success or failure", () => {
  const a = startLoad(noLoad);
  const b = startLoad(a);
  // b succeeds with the file's diagnosis, then a's failure arrives late.
  const bOk = settleLoad(b, b.seq, { invalid: broken });
  assert.equal(settleLoad(bOk, a.seq, { error: { message: "Server error" } }), bOk);
  assert.equal(noFlowView("dup-ids", bOk)?.kind, "invalid");
  // b fails, then a's success (with a diagnosis) arrives late.
  const bFailed = settleLoad(b, b.seq, { error: { message: "Server error" } });
  assert.equal(settleLoad(bFailed, a.seq, { invalid: broken }), bFailed);
  assert.deepEqual(noFlowView("dup-ids", bFailed), { kind: "failed", error: { message: "Server error" } });
});

test("a later successful load replaces an earlier failure, and the other way round", () => {
  const failed = settleLoad(startLoad(noLoad), 1, { error: { message: "Server error" } });
  const next = startLoad(failed);
  assert.equal(noFlowView("dup-ids", settleLoad(next, next.seq, { invalid: broken }))?.kind, "invalid");
  const ok = settleLoad(startLoad(noLoad), 1, { invalid: broken });
  const after = startLoad(ok);
  assert.equal(noFlowView("dup-ids", settleLoad(after, after.seq, { error: { message: "Server error" } }))?.kind, "failed");
});

test("the editor names a broken override and the file it has open instead; other broken files are not overrides (#260)", () => {
  const invalid: InvalidFlow[] = [
    { id: "pr-review", file: "/me/flows/pr-review.flow.json", source: "personal", issues: [{ code: "unreadable", path: "", message: "Unexpected token" }], inEffect: { source: "built-in", file: "/pkg/flows/pr-review.flow.json" } },
    { id: "pr-review", file: "/repo/.agentflows/flows/pr-review.flow.json", source: "project", issues: [{ code: "shadows", path: "id", message: "taken" }] },
  ];
  assert.deepEqual(brokenOverrides("pr-review", invalid), [
    {
      file: "/me/flows/pr-review.flow.json",
      warning: [
        { path: "/me/flows/pr-review.flow.json" },
        { text: ' (personal) doesn\'t load, so the built-in flow "pr-review" from ' },
        { path: "/pkg/flows/pr-review.flow.json" },
        { text: " is used instead. Fix that file to use your version." },
      ],
      problems: [{ message: "Unexpected token", detail: "unreadable" }],
    },
  ]);
  assert.deepEqual(brokenOverrides("other", invalid), []);
});
