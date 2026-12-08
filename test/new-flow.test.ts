import assert from "node:assert/strict";
import test from "node:test";
import { cleanFlowId, createFlow, createHint, takenNote } from "../web/src/new-flow.ts";
import { RequestError, unreachable } from "../web/src/request-error.ts";

const lib = { sources: { "pr-review": "built-in" as const, mine: "personal" as const }, invalid: [{ id: "broken", file: "/x/broken.flow.json", source: "project" as const, issues: [] }] };

test("the typed name becomes the id the flow gets, with no dash at either end (#207)", () => {
  assert.equal(cleanFlowId("My Flow!"), "my-flow");
  assert.equal(cleanFlowId("  --a  b__c-- "), "a-b-c");
  assert.equal(cleanFlowId("pr-review"), "pr-review");
  assert.equal(cleanFlowId("!!!"), "");
});

test("the create button says why it is off: no id yet, no letters or digits, or an id a flow file already has (#206, #207)", () => {
  assert.equal(createHint("", lib), "Type an id");
  assert.equal(createHint("  ", lib), "Type an id");
  assert.equal(createHint("!!!", lib), "Use letters or digits in the id.");
  assert.equal(createHint("PR Review", lib), 'A built-in flow already uses "pr-review". Pick another id.');
  assert.equal(createHint("pr-review", lib), 'A built-in flow already uses "pr-review". Pick another id.');
  assert.equal(takenNote("mine", lib), 'A personal flow already uses "mine". Pick another id.');
  assert.equal(takenNote("broken", lib), 'A project flow already uses "broken". Pick another id.');
  assert.equal(createHint("fresh", lib), null);
});

test("an id that only an object's built-in keys have is free (#206)", () => {
  const parsed = JSON.parse(JSON.stringify(lib));
  for (const id of ["constructor", "tostring", "hasownproperty", "__proto__"]) assert.equal(takenNote(id, parsed), null, id);
});

test("a refused create comes back as the server's message and the file it names, not a throw (#205)", async () => {
  const refused = await createFlow("pr-review", "project", async () => {
    throw Object.assign(new RequestError('A built-in flow already uses the id "pr-review". Pick another id for the new flow.'), { file: "/pkg/flows/pr-review.flow.json" });
  });
  assert.deepEqual(refused, { ok: false, error: { message: 'A built-in flow already uses the id "pr-review". Pick another id for the new flow.' }, file: "/pkg/flows/pr-review.flow.json" });
  // A dropped connection says so in plain words; the browser's own text goes behind Details (#259).
  const offline = await createFlow("x", "personal", async () => {
    throw unreachable(new TypeError("Failed to fetch"));
  });
  assert.deepEqual(offline, { ok: false, error: { message: unreachable(null).message, detail: "Failed to fetch" } });

  let sent: unknown;
  const made = await createFlow("fresh", "personal", async (flow, to, opts) => ((sent = [flow.id, to, opts]), { flow, source: "personal" }));
  assert.deepEqual([made.ok, sent], [true, ["fresh", "personal", { create: true }]]);
});
