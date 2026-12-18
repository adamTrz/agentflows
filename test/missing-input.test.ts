import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { missingInputs, withDefaults } from "../src/model/inputs.ts";

const repo = new URL("..", import.meta.url).pathname;
const flow = {
  format: "agentflows/v1",
  id: "solo",
  name: "Solo",
  version: 1,
  inputs: [{ id: "project", required: true }, { id: "ticket", required: true }, { id: "note" }],
  project: "{{input.project}}",
  start: ["think"],
  nodes: [
    { id: "think", kind: "agent", name: "Think", prompt: "Think.", exits: [{ id: "done", name: "Done" }] },
    { id: "end", kind: "end", name: "Thought" },
  ],
  edges: [{ from: "think", exit: "done", to: "end" }],
};

test("a run that lacks a required input is refused, naming each one; an empty value counts as missing (#192)", () => {
  const f = { ...flow, inputs: flow.inputs.slice(0, 1) };
  assert.deepEqual(missingInputs(f, {}), { missing: ["project"], message: 'Solo needs the input "project".' });
  assert.deepEqual(missingInputs(f, { project: "" }), { missing: ["project"], message: 'Solo needs the input "project".' });
  assert.deepEqual(missingInputs(flow, { note: "x" }), { missing: ["project", "ticket"], message: 'Solo needs the inputs "project", "ticket".' });
  assert.equal(missingInputs(flow, { project: "/repo", ticket: "Fix it" }), undefined);
});

test("a required input with a default takes the default when it has no value, and a value overrides it (#282)", () => {
  const f = { ...flow, inputs: [{ id: "verify", required: true, default: "npm test" }, { id: "note", default: "hi" }, { id: "ticket", required: true }] };
  // Only the required one is filled in: the interpreter already falls back to an optional input's default.
  assert.deepEqual(withDefaults(f, {}), { verify: "npm test" });
  assert.deepEqual(withDefaults(f, { verify: "" }), { verify: "npm test" }, "an empty value counts as none");
  assert.deepEqual(withDefaults(f, { verify: "npm run verify", ticket: "Fix it" }), { verify: "npm run verify", ticket: "Fix it" });
  assert.equal(missingInputs(f, withDefaults(f, {}))?.message, 'Solo needs the input "ticket".');
});

const cli = (args: string[], data: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    // Run outside any project: start and sim fill a missing `project` input from the current one (#367).
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args, "--root", data], { cwd: tmpdir(), env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
  );

for (const command of ["sim", "start"])
  test(`${command} refuses a run that lacks a required input and starts no run (#192)`, async () => {
    const data = mkdtempSync(join(tmpdir(), "flows-home-"));
    mkdirSync(join(data, "flows"), { recursive: true });
    writeFileSync(join(data, "flows", "solo.flow.json"), JSON.stringify(flow));
    const refused = await cli([command, "solo", "--input", "ticket=Fix it"], data);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /^Solo needs the input "project"\. Pass --input project=<value>\.$/m);
    const runs = join(data, "runs");
    assert.deepEqual(existsSync(runs) ? readdirSync(runs) : [], []);
  });

for (const command of ["sim", "start"])
  test(`${command} warns about a broken file another flow stands in for before refusing the run (#192)`, async () => {
    const data = mkdtempSync(join(tmpdir(), "flows-home-"));
    mkdirSync(join(data, "flows"), { recursive: true });
    writeFileSync(join(data, "flows", "investigate-and-decide.flow.json"), "{ broken");
    const refused = await cli([command, "investigate-and-decide"], data);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /^warning: .*investigate-and-decide\.flow\.json \(personal\) doesn't load[^\n]*\n(.*\n)*Investigate and decide needs the input "project"/m);
  });

// A subflow gets its caller's inputs; one the caller doesn't declare stopped the run inside the subflow with SchemaError (#283).
const child = {
  format: "agentflows/v1",
  id: "child",
  name: "Child",
  version: 1,
  inputs: [{ id: "need", required: true }],
  start: ["c"],
  nodes: [
    { id: "c", kind: "command", name: "Echo", command: "echo {{input.need|sh}}" },
    { id: "done", kind: "end", name: "Done" },
  ],
  edges: [{ from: "c", exit: "pass", to: "done" }],
};
const parent = (inputs: { id: string; required?: boolean }[]) => ({
  format: "agentflows/v1",
  id: "parent",
  name: "Parent",
  version: 1,
  inputs,
  start: ["s"],
  nodes: [
    { id: "s", kind: "subflow", name: "S", flow: "child" },
    { id: "e", kind: "end", name: "E" },
  ],
  edges: [{ from: "s", exit: "done", to: "e" }],
});
const subflowHome = (inputs: { id: string; required?: boolean }[]) => {
  const data = mkdtempSync(join(tmpdir(), "flows-home-"));
  mkdirSync(join(data, "flows"), { recursive: true });
  writeFileSync(join(data, "flows", "child.flow.json"), JSON.stringify(child));
  writeFileSync(join(data, "flows", "parent.flow.json"), JSON.stringify(parent(inputs)));
  return data;
};
const subflowGap = '"S" calls "child", which needs the input "need"; add an input "need" to this flow, or map "need" in the node\'s inputs, to pass it on.';

test("check reports a parent flow that doesn't pass a subflow's required input as not ready (#283)", async () => {
  const checked = await cli(["check", "parent"], subflowHome([]));
  assert.equal(checked.code, 1, checked.out);
  assert.match(checked.out, /^NOT READY parent v1 \(personal\)$/m);
  assert.ok(checked.out.includes(`subflow_input_missing at nodes[0].flow: ${subflowGap}`), checked.out);
});

for (const command of ["sim", "start"])
  test(`${command} refuses a parent flow that doesn't pass a subflow's required input, instead of pausing in the subflow (#283)`, async () => {
    const refused = await cli([command, "parent"], subflowHome([]));
    assert.equal(refused.code, 1, refused.out);
    assert.ok(refused.out.includes(`parent: subflow_input_missing at nodes[0].flow: ${subflowGap}`), refused.out);
    assert.doesNotMatch(refused.out, /SchemaError/);
  });

test("sim passes a declared input on to the subflow and finishes (#283)", async () => {
  const done = await cli(["sim", "parent", "--input", "need=here"], subflowHome([{ id: "need", required: true }]));
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /"status": "completed"/);
});

// `required` with a `default` means required, with a fallback: the default goes into the payload before the run starts (#282).
const defaulted = {
  format: "agentflows/v1",
  id: "defaulted",
  name: "Defaulted",
  version: 1,
  inputs: [{ id: "verify", required: true, default: "hello" }],
  start: ["c"],
  nodes: [
    { id: "c", kind: "command", name: "Echo", command: "echo got-{{input.verify|sh}}" },
    { id: "done", kind: "end", name: "Done" },
  ],
  edges: [{ from: "c", exit: "pass", to: "done" }],
};

for (const command of ["sim", "start"])
  test(`${command} runs a required input's default when no --input gives it, and --input overrides it, titling the run by either (#282)`, async () => {
    const data = mkdtempSync(join(tmpdir(), "flows-home-"));
    mkdirSync(join(data, "flows"), { recursive: true });
    writeFileSync(join(data, "flows", "defaulted.flow.json"), JSON.stringify(defaulted));
    const fallback = await cli([command, "defaulted"], data);
    assert.equal(fallback.code, 0, fallback.out);
    assert.match(fallback.out, /"status": "completed"/);
    assert.match(fallback.out, /"got-hello\\n\\nexit code 0\\n/);
    // The default names the run, as a given --input does.
    assert.match(fallback.out, /"title": "Defaulted: hello"/);
    const given = await cli([command, "defaulted", "--input", "verify=bye"], data);
    assert.equal(given.code, 0, given.out);
    assert.match(given.out, /"got-bye\\n\\nexit code 0\\n/);
    assert.match(given.out, /"title": "Defaulted: bye"/);
    // A required input given its default's value still names the run: it is what the run is about, not a leftover default.
    const same = await cli([command, "defaulted", "--input", "verify=hello"], data);
    assert.equal(same.code, 0, same.out);
    assert.match(same.out, /"title": "Defaulted: hello"/);
  });

test("a subflow's required input with a default needs nothing from its caller, and the run uses the default (#283, #282)", async () => {
  const data = mkdtempSync(join(tmpdir(), "flows-home-"));
  mkdirSync(join(data, "flows"), { recursive: true });
  const fallback = { ...child, inputs: [{ id: "need", required: true, default: "fallback" }] };
  writeFileSync(join(data, "flows", "child.flow.json"), JSON.stringify(fallback));
  writeFileSync(join(data, "flows", "parent.flow.json"), JSON.stringify(parent([])));
  const checked = await cli(["check", "parent"], data);
  assert.match(checked.out, /^ready +parent v1 \(personal\)$/m, checked.out);
  const done = await cli(["sim", "parent"], data);
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /"status": "completed"/);
  assert.match(done.out, /"fallback\\n\\nexit code 0\\n/);
  // A caller that declares the input but leaves it empty gets the default too, as a run's start does.
  writeFileSync(join(data, "flows", "parent.flow.json"), JSON.stringify(parent([{ id: "need" }])));
  assert.match((await cli(["sim", "parent"], data)).out, /"fallback\\n\\nexit code 0\\n/);
  assert.match((await cli(["sim", "parent", "--input", "need=given"], data)).out, /"given\\n\\nexit code 0\\n/);
});

// The interpreter's subflow call repeats withDefaults' rule inline, since it can't import (#282). Each case runs a subflow
// call through sim and checks that the child gets what withDefaults gives for the same input.
test("a subflow call fills defaults by the same rule as withDefaults, case by case (#282)", async () => {
  const childInputs: Record<string, { required?: boolean; default?: string }> = { "required, with a default": { required: true, default: "fallback" }, "required, no default": { required: true }, "required, empty default": { required: true, default: "" }, "optional, with a default": { default: "fallback" } };
  const callerValues: Record<string, string | undefined> = { missing: undefined, empty: "", given: "given" };
  const compared: string[] = [];
  const refused: string[] = [];
  for (const [kind, field] of Object.entries(childInputs))
    for (const [how, value] of Object.entries(callerValues)) {
      const data = mkdtempSync(join(tmpdir(), "flows-home-"));
      mkdirSync(join(data, "flows"), { recursive: true });
      const callee = { ...child, inputs: [{ id: "need", ...field }] };
      writeFileSync(join(data, "flows", "child.flow.json"), JSON.stringify({ ...callee, nodes: [{ ...child.nodes[0], command: "echo [{{input.need|sh}}]" }, child.nodes[1]] }));
      // "missing": the caller doesn't declare the input; otherwise it declares it, and --input gives it the value.
      writeFileSync(join(data, "flows", "parent.flow.json"), JSON.stringify(parent(value === undefined ? [] : [{ id: "need" }])));
      const done = await cli(["sim", "parent", ...(value ? ["--input", `need=${value}`] : [])], data);
      const expected = withDefaults(callee, value === undefined ? {} : { need: value }).need;
      // A required input with no default and no declaration is refused before the run (#283), so there's nothing to compare.
      if (expected === undefined && field.required) {
        assert.match(done.out, /subflow_input_missing/, `${kind}, ${how}`);
        refused.push(`${kind}, ${how}`);
        continue;
      }
      assert.equal(done.code, 0, `${kind}, ${how}: ${done.out}`);
      // The interpreter reads an optional input that is missing from the payload as its default.
      const got = done.out.match(/"\[([^\]]*)\]\\n\\nexit code 0\\n/)?.[1];
      assert.equal(got, expected ?? (field.required ? "" : (field.default ?? "")), `${kind}, ${how}: ${done.out}`);
      compared.push(`${kind}, ${how}`);
    }
  // Every case is either compared or refused, by name, so a case that drops out of the comparison turns this red.
  assert.deepEqual(refused, ["required, no default, missing", "required, empty default, missing"]);
  assert.equal(compared.length + refused.length, Object.keys(childInputs).length * Object.keys(callerValues).length);
});
