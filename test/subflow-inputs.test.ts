// A subflow node's `inputs` map (#410): child input id -> a template rendered in the parent's context. The Flows runner
// (`start`) and the simulator (`sim`) run the same interpreter (ADR-0002, ADR-0003); T3 runs its compile. Each is run here.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Effect, Option, Schema } from "effect";
import { compileFlow } from "../src/compiler/compile.ts";
import type { Flow } from "../src/model/flow.ts";
import { checkReadiness, flowWarnings, validateFlow } from "../src/model/validate.ts";

const repo = new URL("..", import.meta.url).pathname;

/** The child prints what it got, so a run's ending message shows each input. */
const child = (inputs: Flow["inputs"] = [{ id: "ticket", required: true }, { id: "focus", required: true, default: "correctness" }, { id: "note" }]): Flow => ({
  format: "agentflows/v1",
  id: "child",
  name: "Child",
  version: 1,
  inputs,
  start: ["c"],
  nodes: [
    { id: "c", kind: "command", name: "Echo", command: "echo [{{input.ticket|sh}}] [{{input.focus|sh}}] [{{input.note|sh}}]" },
    { id: "done", kind: "end", name: "Done" },
  ],
  edges: [{ from: "c", exit: "pass", to: "done" }],
});

const parent = (map: Record<string, unknown> | undefined, inputs: Flow["inputs"] = [{ id: "issue", required: true }]): Flow => ({
  format: "agentflows/v1",
  id: "parent",
  name: "Parent",
  version: 1,
  inputs,
  start: ["s"],
  nodes: [
    { id: "s", kind: "subflow", name: "Call", flow: "child", ...(map === undefined ? {} : { inputs: map }) } as Flow["nodes"][number],
    { id: "e", kind: "end", name: "E" },
  ],
  edges: [{ from: "s", exit: "done", to: "e" }],
});

const lib = (...flows: Flow[]) => new Map(flows.map((f) => [f.id, f] as const));
const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

test("an inputs map is an object of text values keyed by input ids; anything else refuses the save", () => {
  for (const bad of [[], "x", 3, null, { ticket: 3 }, { ticket: null }, { "9bad": "x" }, { "has-dash": "x" }])
    assert.deepEqual(
      validateFlow(parent(bad as Record<string, unknown>)).map((i) => [i.code, i.path]),
      [["invalid_subflow_inputs", "nodes[0].inputs"]],
      JSON.stringify(bad),
    );
  assert.deepEqual(validateFlow(parent({ ticket: "{{input.issue}}", note: "" })), []);
  assert.deepEqual(validateFlow(parent({})), [], "an empty map is fine");
  assert.deepEqual(validateFlow(parent(undefined)), []);
});

test("message and worktree are the walker's own; mapping them refuses the save", () => {
  for (const key of ["message", "worktree"]) {
    const [issue, ...more] = validateFlow(parent({ [key]: "x" }));
    assert.deepEqual(more, []);
    assert.equal(issue.code, "invalid_subflow_inputs");
    assert.equal(issue.path, `nodes[0].inputs.${key}`);
    assert.match(issue.message, new RegExp(`"Call" maps "${key}", which every subflow call sets itself`));
  }
});

test("a mapped key the child doesn't declare blocks the run as subflow_input_unknown, naming it", () => {
  const issues = checkReadiness(parent({ ticket: "{{input.issue}}", tikcet: "x" }), lib(child()));
  assert.deepEqual(issues.map((i) => [i.code, i.path]), [["subflow_input_unknown", "nodes[0].inputs.tikcet"]]);
  assert.equal(issues[0].message, '"Call" maps "tikcet", but "child" has no input "tikcet"; its inputs are "ticket", "focus", "note".');
  const none = checkReadiness(parent({ x: "y" }), lib(child([])))[0];
  assert.equal(none.message, '"Call" maps "x", but "child" has no input "x"; it has no inputs.');
});

test("subflow_input_missing counts a mapped input as supplied, even when the parent lacks an input by that id", () => {
  assert.deepEqual(codes(checkReadiness(parent(undefined), lib(child()))), ["subflow_input_missing"]);
  assert.match(checkReadiness(parent(undefined), lib(child()))[0].message, /add an input "ticket" to this flow, or map "ticket" in the node's inputs, to pass it on\.$/);
  assert.deepEqual(checkReadiness(parent({ ticket: "{{input.issue}}" }), lib(child())), []);
  assert.deepEqual(checkReadiness(parent({ ticket: "fixed text" }, []), lib(child())), [], "a literal value supplies it too");
});

test("a mapped input counts as supplied further down a chain of subflows", () => {
  // top -> middle -> child, where middle maps child's ticket from its own issue input.
  const middle = { ...parent({ ticket: "{{input.issue}}" }), id: "middle", name: "Middle" };
  const top = { ...parent(undefined), id: "top", name: "Top", nodes: [{ ...parent(undefined).nodes[0], flow: "middle" }, parent(undefined).nodes[1]], edges: [{ from: "s", exit: "e", to: "e" }] } as Flow;
  assert.deepEqual(checkReadiness(top, lib(child(), middle)), []);
  const unmapped = { ...middle, nodes: [{ ...middle.nodes[0], inputs: undefined }, middle.nodes[1]] } as Flow;
  assert.deepEqual(codes(checkReadiness(top, lib(child(), unmapped))), ["subflow_input_missing"]);
});

test("a mapped value's template gets the same unknown_filter readiness check and unrendered_template warning as a prompt", () => {
  const filtered = checkReadiness(parent({ ticket: "{{input.issue|shh}}" }), lib(child()));
  assert.deepEqual(filtered.map((i) => [i.code, i.path]), [["unknown_filter", "nodes[0].inputs.ticket"]]);
  assert.match(filtered[0].message, /^"Call" has \{\{input\.issue\|shh\}\} in its "ticket" input: "\|shh" is not a template filter/);
  const shaped = flowWarnings(parent({ ticket: "{{nodes['x'].message}}" }));
  assert.deepEqual(shaped.map((i) => [i.code, i.path]), [["unrendered_template", "nodes[0].inputs.ticket"]]);
});

test("subflow_unknown_key no longer covers inputs, and points an `input` key at it", () => {
  assert.deepEqual(flowWarnings(parent({ ticket: "{{input.issue}}" })), []);
  const f = parent(undefined);
  Object.assign(f.nodes[0], { input: { ticket: "x" } });
  const [warned] = flowWarnings(f);
  assert.equal(warned.code, "subflow_unknown_key");
  assert.match(warned.message, /^"Call" has an "input" key, which Flows ignores: to pass a value under another name, map it in "inputs"/);
});

// --- Engines ---

const cli = (args: string[], data: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args, "--root", data], { cwd: tmpdir(), env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
  );
const home = (...flows: Flow[]) => {
  const data = mkdtempSync(join(tmpdir(), "flows-home-"));
  mkdirSync(join(data, "flows"), { recursive: true });
  for (const f of flows) writeFileSync(join(data, "flows", `${f.id}.flow.json`), JSON.stringify(f));
  return data;
};
/** What the child's Echo printed, from the CLI's run JSON. */
const printed = (out: string) => out.match(/"(\[[^\]]*\] \[[^\]]*\] \[[^\]]*\])\\n\\nexit code 0/)?.[1];

// Mapped values render in the parent's context: inputs and literal text. A mapped key wins over a parent input with the same
// id, a required one that renders empty takes the child's default, and an optional one that renders empty stays empty.
const mapped = parent({ ticket: "#{{input.issue}}", focus: "{{input.blank}}", note: "from {{input.issue|sh}}" }, [{ id: "issue", required: true }, { id: "ticket" }, { id: "blank" }]);
const expected = "[#42] [correctness] [from '42']";

for (const command of ["start", "sim"])
  test(`${command} renders each mapped value in the parent's context and passes it to the child`, async () => {
    const done = await cli([command, "parent", "--input", "issue=42", "--input", "ticket=by-name"], home(child(), mapped));
    assert.equal(done.code, 0, done.out);
    assert.match(done.out, /"status": "completed"/);
    assert.equal(printed(done.out), expected, done.out);
  });

test("sim still passes unmapped inputs by id alongside the map", async () => {
  const byName = parent({ note: "n" }, [{ id: "ticket", required: true }]);
  const done = await cli(["sim", "parent", "--input", "ticket=T-1"], home(child(), byName));
  assert.equal(done.code, 0, done.out);
  assert.equal(printed(done.out), "[T-1] [correctness] [n]", done.out);
});

// The editor's placeholder for a blank field says what the child gets (web/src/subflow-inputs.ts): an unmapped optional input
// takes its default. A mapped one that renders empty is a value, as an empty --input is, so only a required input's default fills it.
test("sim gives an unmapped optional input its default, and keeps one mapped to an empty value empty", async () => {
  const inputs = [{ id: "ticket", required: true }, { id: "focus", default: "dflt" }, { id: "note", default: "dflt" }];
  const flow = parent({ ticket: "t", note: "{{input.blank}}" }, [{ id: "blank" }]);
  const done = await cli(["sim", "parent"], home(child(inputs), flow));
  assert.equal(done.code, 0, done.out);
  assert.equal(printed(done.out), "[t] [dflt] []", done.out);
});

test("sim renders nodes.<id>.message and message from the parent's run", async () => {
  const flow: Flow = {
    ...parent({ ticket: "{{nodes.prep.exit}}", note: "{{message}}" }, []),
    start: ["prep"],
    nodes: [{ id: "prep", kind: "command", name: "Prep", command: "printf hi" }, ...parent({ ticket: "{{nodes.prep.exit}}", note: "{{message}}" }, []).nodes],
    edges: [{ from: "prep", exit: "pass", to: "s" }, ...parent(undefined).edges],
  };
  const done = await cli(["sim", "parent"], home(child(), flow));
  assert.equal(done.code, 0, done.out);
  // The child's command shows each value as the walker rendered it, before the shell ran it.
  assert.ok(done.out.includes(String.raw`$ echo ['pass'] ['correctness'] ['hi\n\nexit code 0\n$ printf hi']`), done.out);
});

test("on T3, the compiled walker renders the map into the child's payload", async () => {
  const flows = lib(child(), mapped);
  const bodies: ((payload: object) => Effect.Effect<unknown, unknown>)[] = [];
  const payloads: Record<string, unknown>[] = [];
  const T3 = {
    workflow: (_name: string, _opts: unknown, body: (payload: object) => Effect.Effect<unknown, unknown>) => (bodies.push(body), body),
    agent: () => Effect.die(new Error("no agent")),
    step: (_name: string, _opts: unknown, effect: Effect.Effect<unknown>) => effect,
    title: () => Effect.void,
    stop: (reason: string) => Effect.fail(new Error(reason)),
    ask: () => Effect.die(new Error("no ask")),
    invoke: (_name: string, _def: unknown, payload: Record<string, unknown>) => (payloads.push(payload), Effect.succeed({ outcome: "completed", value: { ending: "done", message: "child done" } })),
  };
  const file = join(mkdtempSync(join(tmpdir(), "t3f-t3-")), "flow.mjs");
  writeFileSync(file, compileFlow("parent", flows, "t3").source);
  Object.assign(globalThis, { T3, Effect, Schema, Option });
  await import(pathToFileURL(file).href);
  const result = await Effect.runPromise(bodies.at(-1)!({ issue: "42", ticket: "by-name", message: "go" }) as Effect.Effect<unknown>);
  assert.deepEqual(result, { ending: "e", message: "child done" });
  assert.deepEqual(payloads, [{ issue: "42", ticket: "#42", blank: "", focus: "correctness", note: "from '42'", message: "go" }]);
});
