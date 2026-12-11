import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { missingInputs } from "../src/model/inputs.ts";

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
  assert.equal(missingInputs(f, {}, "cli"), 'solo needs the input "project" (--input project=<value>)');
  assert.equal(missingInputs(f, { project: "" }, "cli"), 'solo needs the input "project" (--input project=<value>)');
  assert.equal(missingInputs(f, {}), 'Solo needs the input "project".');
  assert.equal(missingInputs(flow, { note: "x" }, "cli"), 'solo needs the inputs "project", "ticket" (--input project=<value> --input ticket=<value>)');
  assert.equal(missingInputs(flow, { project: "/repo", ticket: "Fix it" }), undefined);
  // The run's payload schema decodes a required input before the interpreter reads its default, so a run without it pauses.
  assert.equal(missingInputs({ ...flow, inputs: [{ id: "verify", required: true, default: "npm test" }] }, {}), 'Solo needs the input "verify".', "a default does not supply a required input");
});

const cli = (args: string[], data: string) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args, "--root", data], { env: { ...process.env, AGENTFLOWS_HOME: data } }, (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
  );

for (const command of ["sim", "start"])
  test(`${command} refuses a run that lacks a required input and starts no run (#192)`, async () => {
    const data = mkdtempSync(join(tmpdir(), "flows-home-"));
    mkdirSync(join(data, "flows"), { recursive: true });
    writeFileSync(join(data, "flows", "solo.flow.json"), JSON.stringify(flow));
    const refused = await cli([command, "solo", "--input", "ticket=Fix it"], data);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /^solo needs the input "project" \(--input project=<value>\)$/m);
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
    assert.match(refused.out, /^warning: .*investigate-and-decide\.flow\.json \(personal\) doesn't load[^\n]*\n(.*\n)*investigate-and-decide needs the input "project"/m);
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
const subflowGap = '"S" calls "child", which needs the input "need"; add an input "need" to this flow to pass it on.';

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
