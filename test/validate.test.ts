import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileFlow, FlowIssues } from "../src/compiler/compile.ts";
import { stepSkills, type Flow } from "../src/model/flow.ts";
import { checkModels, t3SetUp } from "../src/model/models.ts";
import { checkReadiness, flowWarnings, TEMPLATE_PATTERN, validateFlow } from "../src/model/validate.ts";
import { simulate } from "../src/sim/run.ts";
import { issuesByNode, toReactFlow } from "../web/src/graph.ts";

const base = (over: Partial<Flow>): Flow => ({
  format: "agentflows/v1",
  id: "t",
  name: "t",
  version: 1,
  inputs: [],
  project: "/tmp",
  start: ["a"],
  nodes: [],
  edges: [],
  ...over,
});
const agent = (id: string, exits = ["done"]) => ({ id, kind: "agent" as const, name: id, prompt: "p", exits: exits.map((x) => ({ id: x, name: x })) });
const codes = (flow: Flow, lib = new Map<string, Flow>()) => checkReadiness(flow, lib).map((i) => i.code).sort();

test("structural validation rejects malformed documents", () => {
  assert.deepEqual(validateFlow({}).map((i) => i.code).slice(0, 2), ["format", "invalid_id"]);
  const bad = base({ nodes: [agent("a"), agent("a")], edges: [{ from: "a", exit: "done", to: "zz" }] });
  assert.deepEqual(validateFlow(bad).map((i) => i.code).sort(), ["duplicate_node_id", "unknown_edge_target"]);
});

test("a command node takes an optional timeout duration", () => {
  const command = (timeout?: string) => base({ start: ["c"], nodes: [{ id: "c", kind: "command", name: "c", command: "true", ...(timeout ? { timeout } : {}) }] });
  assert.deepEqual(validateFlow(command("10 minutes")), []);
  assert.deepEqual(validateFlow(command("soon")).map((i) => [i.code, i.path]), [["invalid_duration", "nodes[0].timeout"]]);
});

test("an agent node's runtimeMode is one of the four modes, so a typo cannot pass as a mode", () => {
  const withMode = (runtimeMode: string) => base({ nodes: [{ ...agent("a"), runtimeMode } as never] });
  assert.deepEqual(validateFlow(withMode("approval-required")), []);
  assert.deepEqual(validateFlow(withMode("approval_required")).map((i) => [i.code, i.path]), [["invalid_runtime_mode", "nodes[0].runtimeMode"]]);
});

test("a flow and its agent nodes declare skills: names, optionally after their plugin, each once (#45)", () => {
  const ok = base({ skills: ["grilling", "mattpocock-skills:pr"], nodes: [{ ...agent("a"), skills: ["diagnosing-bugs", "to-spec"] }] });
  assert.deepEqual(validateFlow(ok), []);
  assert.deepEqual(validateFlow(base({ skills: [], nodes: [agent("a")] })), [], "an empty list is allowed");
  const bad = (flowSkills: unknown, nodeSkills?: unknown) =>
    validateFlow(base({ skills: flowSkills, nodes: [{ ...agent("a"), ...(nodeSkills !== undefined && { skills: nodeSkills }) }] } as never)).map((i) => [i.code, i.path]);
  assert.deepEqual(bad("grilling"), [["invalid_skills", "skills"]]);
  assert.deepEqual(bad(["grilling", "grilling"]), [["duplicate_skill", "skills[1]"]]);
  assert.deepEqual(bad(["Grilling", "", "a:b:c", ":pr", "pr:", "has space", 3]), [0, 1, 2, 3, 4, 5, 6].map((i) => ["invalid_skill", `skills[${i}]`]));
  assert.deepEqual(bad(undefined, { pr: true }), [["invalid_skills", "nodes[0].skills"]]);
  assert.deepEqual(bad(undefined, ["pr", "../pr"]), [["invalid_skill", "nodes[0].skills[1]"]]);
  assert.deepEqual(bad(undefined, ["pr", "pr"]), [["duplicate_skill", "nodes[0].skills[1]"]]);
  assert.deepEqual(bad(["pr"], ["pr"]), [], "a node may repeat a flow skill");
  const onKind = (node: object) => validateFlow(base({ nodes: [agent("a"), { ...node, skills: ["pr"] } as never] })).map((i) => [i.code, i.path]);
  for (const node of [
    { id: "h", kind: "human", name: "h", title: "t", choices: [] },
    { id: "c", kind: "command", name: "c", command: "true" },
    { id: "e", kind: "end", name: "e" },
  ])
    assert.deepEqual(onKind(node), [["invalid_skills", "nodes[1].skills"]], `a ${node.kind} node takes no skills`);
  assert.deepEqual(onKind({ id: "x", kind: "agentt", name: "x" }), [["invalid_kind", "nodes[1].kind"]], "a misspelled kind reports the kind, not the skills");
});

test("a step relies on its flow's skills plus its own, each once (#45)", () => {
  const node = { ...agent("a"), skills: ["pr", "grilling"] };
  assert.deepEqual(stepSkills(base({ skills: ["grilling", "diagnosing-bugs"], nodes: [node] }), node), ["grilling", "diagnosing-bugs", "pr"]);
  assert.deepEqual(stepSkills(base({ nodes: [agent("b")] }), agent("b")), []);
  // A flow's skills reach the agent steps in its own file only; a subflow's steps take their own flow's skills.
  const child = base({ id: "child", skills: ["pr"], nodes: [agent("c")] });
  const parent = base({ id: "parent", skills: ["grilling"], start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "s", flow: "child" }] });
  assert.deepEqual(validateFlow(parent), []);
  assert.deepEqual(stepSkills(child, child.nodes[0] as never), ["pr"], "the parent's grilling does not reach the subflow's step");
});

test("the implement chain and investigate-and-decide declare the skills their prompts name, and the chain no longer names pr-body (#45)", () => {
  const read = (id: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "flows", `${id}.flow.json`), "utf8")) as Flow;
  const declared = (flow: Flow) => Object.fromEntries(flow.nodes.flatMap((n) => (n.kind === "agent" && n.skills ? [[n.id, n.skills]] : [])));
  const chain = read("implement-chain");
  const investigate = read("investigate-and-decide");
  assert.deepEqual(validateFlow(chain), []);
  assert.deepEqual(validateFlow(investigate), []);
  assert.deepEqual(declared(chain), { "pr-draft": ["pr"] });
  assert.deepEqual(declared(investigate), { investigate: ["diagnosing-bugs"], grill: ["grilling"] });
  assert.doesNotMatch(JSON.stringify(chain), /pr-body/);
  assert.doesNotMatch(JSON.stringify(investigate), /investigate-first/);
});

test("readiness catches unbounded loops, lonely joins, unknown exits and unreachable nodes", () => {
  const flow = base({
    nodes: [agent("a"), agent("b"), { id: "j", kind: "join", name: "j" }, { id: "e", kind: "end", name: "e" }, agent("orphan")],
    edges: [
      { from: "a", exit: "done", to: "b" },
      { from: "b", exit: "done", to: "a" },
      { from: "b", exit: "nope", to: "j" },
      { from: "j", exit: "output", to: "e" },
    ],
  });
  assert.deepEqual(codes(flow), ["join_sources_required", "unbounded_loop", "unknown_exit", "unreachable"]);
});

test("a loop through a condition or a human step is allowed", () => {
  const flow = base({
    nodes: [agent("a", ["again", "ok"]), { id: "c", kind: "condition", name: "c", rules: [{ exit: "stop", name: "s", fromVisit: 3 }] }, { id: "e", kind: "end", name: "e" }],
    edges: [
      { from: "a", exit: "again", to: "c" },
      { from: "c", exit: "otherwise", to: "a" },
      { from: "c", exit: "stop", to: "e" },
      { from: "a", exit: "ok", to: "e" },
    ],
  });
  assert.deepEqual(codes(flow), []);
});

test("subflow cycles are refused", () => {
  const a = base({ id: "fa", start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "s", flow: "fb" }], edges: [] });
  const b = base({ id: "fb", start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "s", flow: "fa" }, { id: "e", kind: "end", name: "e" }], edges: [] });
  const lib = new Map([["fa", a], ["fb", b]]);
  assert.ok(codes(a, lib).includes("subflow_cycle"));
});

test("a subflow call that leaves out one of the subflow's required inputs is refused, naming the subflow and the input (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const child = base({ id: "child", inputs: [{ id: "need", required: true }, { id: "spare" }], start: ["e"], nodes: [end] });
  const parent = (inputs: Flow["inputs"]) => base({ id: "parent", inputs, start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "Call child", flow: "child" }, end], edges: [{ from: "s", exit: "e", to: "e" }] });
  const lib = new Map([["child", child]]);
  assert.deepEqual(checkReadiness(parent([]), lib), [
    { code: "subflow_input_missing", path: "nodes[0].flow", message: '"Call child" calls "child", which needs the input "need"; add an input "need" to this flow to pass it on.' },
  ]);
  // The subflow gets the parent's declared inputs, filled in or empty, so declaring it is enough; an optional input needs nothing.
  assert.deepEqual(codes(parent([{ id: "need" }]), lib), []);
  // A required input with a default needs nothing from the caller: the call fills the default in (#282).
  const defaulted = new Map([["child", { ...child, inputs: [{ id: "need", required: true, default: "x" }] }]]);
  assert.deepEqual(codes(parent([]), defaulted), []);
});

test("a nested subflow's required input must reach it through every flow on the way (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const call = (flow: string) => ({ id: "s", kind: "subflow" as const, name: `Call ${flow}`, flow });
  const grand = base({ id: "grand", inputs: [{ id: "deep", required: true }], start: ["e"], nodes: [end] });
  const child = base({ id: "child", inputs: [], start: ["s"], nodes: [call("grand"), end], edges: [{ from: "s", exit: "e", to: "e" }] });
  const parent = base({ id: "parent", inputs: [{ id: "deep", required: true }], start: ["s"], nodes: [call("child"), end], edges: [{ from: "s", exit: "e", to: "e" }] });
  const lib = new Map([["grand", grand], ["child", child]]);
  // The parent declares it, but the child in between doesn't, so it never reaches the grandchild.
  assert.deepEqual(checkReadiness(parent, lib).map((i) => [i.code, i.path, i.message]), [
    ["subflow_input_missing", "nodes[0].flow", `"Call child" calls "child", which calls "grand", which needs the input "deep" that "child" doesn't declare.`],
  ]);
  assert.deepEqual(codes(parent, new Map([["grand", grand], ["child", { ...child, inputs: [{ id: "deep" }] }]])), []);
});

test("a subflow's required input \"message\" is supplied by every call, at any depth; \"worktree\" is not (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const call = (flow: string) => ({ id: "s", kind: "subflow" as const, name: `Call ${flow}`, flow });
  const needs = (id: string, input: string) => base({ id, inputs: [{ id: input, required: true }], start: ["e"], nodes: [end] });
  const calling = (id: string, flow: string) => base({ id, inputs: [], start: ["s"], nodes: [call(flow), end], edges: [{ from: "s", exit: "e", to: "e" }] });
  // The interpreter passes the caller's message into every subflow call, so a parent with no inputs supplies it.
  const direct = new Map([["child", needs("child", "message")]]);
  assert.deepEqual(checkReadiness(calling("parent", "child"), direct).filter((i) => i.code === "subflow_input_missing"), []);
  // The middle flow doesn't declare it either, and still passes its own message on.
  const deep = new Map([["grand", needs("grand", "message")], ["child", calling("child", "grand")]]);
  assert.deepEqual(checkReadiness(calling("parent", "child"), deep).filter((i) => i.code === "subflow_input_missing"), []);
  // A worktree is passed only when the run has one, so a required one still needs declaring.
  assert.deepEqual(codes(calling("parent", "child"), new Map([["child", needs("child", "worktree")]])), ["subflow_input_missing"]);
});

test("a subflow chain of four flows checks each call against its own caller, and names the flow with the gap (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const calling = (id: string, inputs: Flow["inputs"], flow: string) =>
    base({ id, inputs, start: ["s"], nodes: [{ id: "s", kind: "subflow", name: `Call ${flow}`, flow }, end], edges: [{ from: "s", exit: "e", to: "e" }] });
  const deep = [{ id: "deep", required: true }];
  const chain = (childInputs: Flow["inputs"], grandInputs: Flow["inputs"]) =>
    new Map([["greatgrand", base({ id: "greatgrand", inputs: deep, start: ["e"], nodes: [end] })], ["grandchild", calling("grandchild", grandInputs, "greatgrand")], ["child", calling("child", childInputs, "grandchild")]]);
  const parent = calling("parent", deep, "child");
  // Every flow on the way declares it, so each call passes it on and the run reaches greatgrand with it.
  assert.deepEqual(codes(parent, chain(deep, deep)), []);
  // Grandchild, which calls greatgrand directly, doesn't declare it, so greatgrand never gets it: grandchild is named.
  assert.deepEqual(checkReadiness(parent, chain(deep, [])).map((i) => i.message), [
    `"Call child" calls "child", which calls "grandchild", which calls "greatgrand", which needs the input "deep" that "grandchild" doesn't declare.`,
  ]);
  // Child doesn't declare it, so grandchild gets nothing to pass on; child is named, for its call to grandchild.
  assert.deepEqual(checkReadiness(parent, chain([], deep)).map((i) => i.message), [
    `"Call child" calls "child", which calls "grandchild", which needs the input "deep" that "child" doesn't declare.`,
  ]);
});

test("a diamond of subflows reports a shared gap once, naming the same chain whatever the node order (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const calling = (id: string, inputs: Flow["inputs"], flows: string[]) =>
    base({
      id,
      inputs,
      start: flows.map((_, i) => `s${i}`),
      nodes: [...flows.map((flow, i) => ({ id: `s${i}`, kind: "subflow" as const, name: `Call ${flow}`, flow })), end],
      edges: flows.map((_, i) => ({ from: `s${i}`, exit: "e", to: "e" })),
    });
  const deep = [{ id: "deep", required: true }];
  // child calls a and b, both call mid, and mid calls bottom without declaring the input bottom needs.
  const lib = (order: string[]) =>
    new Map([
      ["bottom", base({ id: "bottom", inputs: deep, start: ["e"], nodes: [end] })],
      ["mid", calling("mid", [], ["bottom"])],
      ["a", calling("a", [], ["mid"])],
      ["b", calling("b", [], ["mid"])],
      ["child", calling("child", [], order)],
    ]);
  const parent = calling("parent", [], ["child"]);
  const expected = [`"Call child" calls "child", which calls "a", which calls "mid", which calls "bottom", which needs the input "deep" that "mid" doesn't declare.`];
  assert.deepEqual(checkReadiness(parent, lib(["a", "b"])).map((i) => i.message), expected);
  assert.deepEqual(checkReadiness(parent, lib(["b", "a"])).map((i) => i.message), expected);
});

test("stacked subflow diamonds are checked once per flow, not once per path (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const calling = (id: string, flows: string[]) =>
    base({
      id,
      inputs: [],
      start: flows.map((_, i) => `s${i}`),
      nodes: [...flows.map((flow, i) => ({ id: `s${i}`, kind: "subflow" as const, name: `Call ${flow}`, flow })), end],
      edges: flows.map((_, i) => ({ from: `s${i}`, exit: "e", to: "e" })),
    });
  // 40 layers of two flows each calling both flows of the next layer: 2^40 paths down to the bottom flow.
  const layers = 40;
  const lib = new Map<string, Flow>([["bottom", base({ id: "bottom", inputs: [{ id: "deep", required: true }], start: ["e"], nodes: [end] })]]);
  for (let l = layers - 1; l >= 0; l--)
    for (const side of ["x", "y"]) lib.set(`${side}${l}`, calling(`${side}${l}`, l === layers - 1 ? ["bottom"] : [`x${l + 1}`, `y${l + 1}`]));
  const issues = checkReadiness(calling("parent", ["x0"]), lib);
  // One gap per flow that calls bottom without declaring "deep": x39 and y39, each reached by its shortest chain.
  assert.deepEqual(issues.map((i) => i.message.match(/that "(\w+)" doesn't declare/)?.[1]), ["x39", "y39"]);
});

test("a cycle among library subflows below the checked flow still reports every gap, and compile refuses the run (#283)", () => {
  const end = { id: "e", kind: "end" as const, name: "e" };
  const calling = (id: string, flows: string[], inputs: Flow["inputs"] = []) =>
    base({
      id,
      inputs,
      start: flows.map((_, i) => `s${i}`),
      nodes: [...flows.map((flow, i) => ({ id: `s${i}`, kind: "subflow" as const, name: `Call ${flow}`, flow })), end],
      edges: flows.map((_, i) => ({ from: `s${i}`, exit: "e", to: "e" })),
    });
  const needs = (id: string, input: string) =>
    base({ id, inputs: [{ id: input, required: true }], start: ["c"], nodes: [{ id: "c", kind: "command", name: "Run", command: "true" }, end], edges: [{ from: "c", exit: "pass", to: "e" }] });
  // parent calls a; a, b and c call round in a cycle that doesn't pass through parent, and each calls a flow it leaves short.
  const lib = new Map<string, Flow>([
    ["parent", calling("parent", ["a"])],
    ["a", calling("a", ["b", "na"])],
    ["b", calling("b", ["c", "nb"])],
    ["c", calling("c", ["a", "nc"])],
    ["na", needs("na", "x")],
    ["nb", needs("nb", "y")],
    ["nc", needs("nc", "z")],
  ]);
  const short = (flow: string) => checkReadiness(lib.get(flow)!, lib).flatMap((i) => i.message.match(/that "(\w+)" doesn't declare/)?.[1] ?? []);
  assert.deepEqual(short("parent"), ["c", "b", "a"]);
  // Readiness of parent alone doesn't see the cycle, but every run compiles first, and compile checks each flow it bundles.
  assert.throws(
    () => compileFlow("parent", lib),
    (e: unknown) => e instanceof FlowIssues && e.issues.some((i) => i.code === "subflow_cycle"),
  );
});

test("nested parallel branches join in the right place and every step name is unique", async () => {
  // a fans out to b and c; c fans out again to d and e; d and e join, then that join and b join.
  const flow = base({
    id: "nested",
    nodes: [
      agent("a"), agent("b"), agent("c"), agent("d"), agent("e"),
      { id: "inner", kind: "join", name: "inner" }, agent("after-inner"),
      { id: "outer", kind: "join", name: "outer" }, { id: "end", kind: "end", name: "end" },
    ],
    edges: [
      { from: "a", exit: "done", to: "b" }, { from: "a", exit: "done", to: "c" },
      { from: "c", exit: "done", to: "d" }, { from: "c", exit: "done", to: "e" },
      { from: "d", exit: "done", to: "inner" }, { from: "e", exit: "done", to: "inner" },
      { from: "inner", exit: "output", to: "after-inner" },
      { from: "after-inner", exit: "done", to: "outer" }, { from: "b", exit: "done", to: "outer" },
      { from: "outer", exit: "output", to: "end" },
    ],
  });
  const lib = new Map([["nested", flow]]);
  assert.deepEqual(codes(flow, lib), []);
  const answer = (id: string, delayMs: number) => [{ exit: "done", message: `from ${id}`, delayMs }];
  const script = { agents: Object.fromEntries(["a", "b", "c", "d", "e", "after-inner"].map((id, i) => [id, answer(id, 5 + ((i * 7) % 20))])) };
  const detail = await simulate("nested", lib, {}, script, mkdtempSync(join(tmpdir(), "t3f-")), "n1");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const names = detail.steps.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...names].sort(), ["a", "after-inner@1", "b@0", "c@1", "d@1.0", "e@1.1", "end", "inner@1", "outer"].sort());
  const outer = detail.steps.find((s) => s.name === "outer")!.result as string;
  assert.equal(outer, "## From after-inner\n\nfrom after-inner\n\n## From b\n\nfrom b");
});

const caches = join(import.meta.dirname, "fixtures", "t3-caches");
const claudeModel = (model: string, options?: { id: string; value: string | boolean }[]) => ({ instanceId: "claudeAgent", model, ...(options && { options }) });

test("check reports an unknown model slug and names the valid ones", () => {
  const flow = base({ nodes: [{ ...agent("a"), model: claudeModel("claude-opus-9") }] });
  const { errors } = checkModels(flow, caches);
  assert.deepEqual(errors.map((i) => [i.code, i.path]), [["unknown_model", "nodes[0].model"]]);
  assert.match(errors[0].message, /claude-opus-9/);
  assert.match(errors[0].message, /claude-opus-5-5, claude-haiku-4-5/);
});

test("a provider with no cache file is a warning, not an error", () => {
  const flow = base({ nodes: [{ ...agent("a"), model: { instanceId: "codex", model: "gpt-x" } }] });
  const { errors, warnings } = checkModels(flow, caches);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings.map((i) => [i.code, i.path]), [["model_cache_missing", "nodes[0].model"]]);
  assert.match(warnings[0].message, /codex\.json/);
});

test("T3 is set up when a T3 CLI is configured or T3 has written a provider cache, and not otherwise (#190)", () => {
  const empty = mkdtempSync(join(tmpdir(), "flows-caches-"));
  assert.equal(t3SetUp(join(empty, "missing"), undefined), false);
  assert.equal(t3SetUp(empty, undefined), false);
  assert.equal(t3SetUp(empty, "node t3.mjs"), true);
  assert.equal(t3SetUp(caches, undefined), true);
});

test("check reports an unknown effort value and names the valid ones", () => {
  const flow = base({ nodes: [{ ...agent("a"), model: claudeModel("claude-opus-5-5", [{ id: "effort", value: "ultra" }]) }] });
  const { errors } = checkModels(flow, caches);
  assert.deepEqual(errors.map((i) => [i.code, i.path]), [["unknown_option_value", "nodes[0].model.options[0].value"]]);
  assert.match(errors[0].message, /"ultra"/);
  assert.match(errors[0].message, /low, medium, high/);
});

test("check reports an option the model does not have and names the ones it has", () => {
  const flow = base({ nodes: [{ ...agent("a"), model: claudeModel("claude-haiku-4-5", [{ id: "effort", value: "high" }]) }] });
  const { errors } = checkModels(flow, caches);
  assert.deepEqual(errors.map((i) => [i.code, i.path]), [["unknown_option", "nodes[0].model.options[0].id"]]);
  assert.match(errors[0].message, /"effort"/);
  assert.match(errors[0].message, /thinking/);
});

test("check covers the flow's default model and skips nodes that continue a thread", () => {
  const flow = base({
    model: claudeModel("claude-opus-9"),
    nodes: [agent("a"), { ...agent("b"), continueThreadOf: "a", model: claudeModel("also-wrong") }],
  });
  assert.deepEqual(checkModels(flow, caches).errors.map((i) => [i.code, i.path]), [["unknown_model", "model"]]);
  // The continuing node keeps a's model; readiness already asks to remove its own.
  assert.ok(codes(flow).includes("thread_options_conflict"));
  // A node that continues itself opens its thread on the first visit, so it may set its own mode there (#127).
  const loop = base({ nodes: [{ ...agent("a"), continueThreadOf: "a", runtimeMode: "full-access" }] });
  assert.ok(!codes(loop).includes("thread_options_conflict"));
});

test("a model that needs a newer provider is an error that says which version", () => {
  const flow = base({ nodes: [{ ...agent("a"), model: claudeModel("claude-fable-5-2") }] });
  const { errors } = checkModels(flow, caches);
  assert.deepEqual(errors.map((i) => [i.code, i.path]), [["model_update_required", "nodes[0].model"]]);
  assert.match(errors[0].message, /2\.1\.321/);
  assert.match(errors[0].message, /2\.1\.319/);
});

test("an unlisted model only warns when the provider's list is incomplete or a placeholder", () => {
  const flow = base({
    nodes: [
      { ...agent("a"), model: { instanceId: "claudePartial", model: "claude-sonnet-9" } },
      { ...agent("b"), model: { instanceId: "acpRegistry_github_copilot", model: "gpt-6.1-terra", options: [{ id: "reasoning_effort", value: "high" }] } },
    ],
  });
  const { errors, warnings } = checkModels(flow, caches);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings.map((i) => [i.code, i.path]), [["model_unlisted", "nodes[0].model"], ["model_unlisted", "nodes[1].model"]]);
  assert.match(warnings[0].message, /claude-sonnet-9/);
  assert.match(warnings[1].message, /gpt-6\.1-terra/);
});

test("an incomplete list still rejects update-required models and bad settings on listed ones", () => {
  const partial = (model: string, options?: { id: string; value: string }[]) => ({ instanceId: "claudePartial", model, ...(options && { options }) });
  const flow = base({
    nodes: [
      { ...agent("a"), model: partial("claude-fable-5-2") },
      { ...agent("b"), model: partial("claude-opus-5-5", [{ id: "effort", value: "max" }]) },
    ],
  });
  const { errors, warnings } = checkModels(flow, caches);
  assert.deepEqual(errors.map((i) => [i.code, i.path]), [
    ["model_update_required", "nodes[0].model"],
    ["unknown_option_value", "nodes[1].model.options[0].value"],
  ]);
  assert.deepEqual(warnings, []);
});

// #131: an agent's message or a run's input spliced bare into a shell command runs as shell code.
test("readiness refuses a bare {{message}}, {{nodes.*}} or {{input.*}} in a command's command or cwd, and takes |sh and |raw", () => {
  const command = (cmd: string, cwd?: string) =>
    base({ start: ["c"], nodes: [{ id: "c", kind: "command", name: "Post", command: cmd, ...(cwd === undefined ? {} : { cwd }) }] });
  const bare = (flow: Flow) => checkReadiness(flow).filter((i) => i.code === "bare_placeholder").map((i) => i.path);
  for (const p of ["{{message}}", "{{ message }}", "{{nodes.plan.message}}", "{{nodes.plan}}", "{{input.pr}}"]) {
    assert.deepEqual(bare(command(`gh pr comment 1 --body "${p}"`)), ["nodes[0].command"], p);
    assert.deepEqual(bare(command("make", `/work/${p}`)), ["nodes[0].cwd"], p);
  }
  for (const ok of ["{{message|sh}}", "{{ input.pr | sh }}", "{{nodes.plan.message|raw}}", "{{input.verify|raw}}", "{{flow.unknown}}", "{x}"])
    assert.deepEqual(bare(command(`echo ${ok}`, `/work/${ok}`)), [], ok);
  const issue = checkReadiness(command("echo {{input.pr}} {{input.pr}}")).find((i) => i.code === "bare_placeholder")!;
  assert.match(issue.message, /\{\{input\.pr\|sh\}\}.*\{\{input\.pr\|raw\}\}/);
  assert.equal(bare(command("echo {{input.pr}} {{input.pr}}")).length, 1, "one issue per placeholder, not per use");
  assert.deepEqual(validateFlow(command("echo {{message}}")), [], "a saved draft may still hold one; only a run is refused");
});

test("the editor marks the command node that holds a bare placeholder", () => {
  const flow = base({
    start: ["a"],
    nodes: [agent("a"), { id: "post", kind: "command", name: "Post", command: 'gh pr comment 1 --body "{{message}}"' }, { id: "e", kind: "end", name: "e" }],
    edges: [
      { from: "a", exit: "done", to: "post" },
      { from: "post", exit: "pass", to: "e" },
    ],
  });
  const { nodes } = toReactFlow(flow, new Map(), { issuesByNode: issuesByNode(flow, checkReadiness(flow)), t3Cli: false });
  const count = (id: string) => (nodes.find((n) => n.id === id)!.data as { issueCount: number }).issueCount;
  assert.deepEqual([count("a"), count("post"), count("e")], [0, 1, 0]);
});

// #375: render fills in only {{message}}, {{input.<id>}} and {{nodes.<id>[.message|.exit]}}; anything else reaches the agent or the shell as written.
test("flowWarnings names each template the renderer leaves as written, by node and field (#375)", () => {
  const flow = (prompt: string, extra: Partial<Flow> = {}) =>
    base({ start: ["a"], nodes: [{ ...agent("a"), prompt }], ...extra });
  const warned = (f: Flow) => flowWarnings(f).filter((i) => i.code === "unrendered_template").map((i) => [i.path, i.message]);
  for (const shape of ["{{nodes['x'].message}}", '{{nodes["x"].exit}}', "{{input[0]}}", "{{ nodes.x message }}", "{{foo}}", "{{message.text}}", "{{flow.unknown}}"]) {
    const found = warned(flow(`Read ${shape} and go.`));
    assert.equal(found.length, 1, shape);
    assert.equal(found[0][0], "nodes[0].prompt", shape);
    assert.ok(found[0][1].includes(`"a" has ${shape} in its prompt`), found[0][1]);
    assert.match(found[0][1], /\{\{message\}\}, \{\{input\.<id>\}\}, \{\{nodes\.<id>\.message\}\} or \{\{nodes\.<id>\.exit\}\}/);
  }
  for (const ok of ["{{message}}", "{{ input.pr }}", "{{nodes.plan}}", "{{nodes.plan.exit}}", "{{input.pr|sh}}", "{{ nodes.x.message | raw }}", "{x}", "no template", "{{{message}}}", "{{ then {{message}}"])
    assert.deepEqual(warned(flow(`Read ${ok}.`)), [], ok);
  assert.equal(warned(flow("{{foo}} then {{foo}}")).length, 1, "one warning per shape and field, not per use");

  const everywhere = base({
    project: "/work/{{project}}",
    start: ["h"],
    nodes: [
      { id: "h", kind: "human", name: "Ask", title: "OK {{nodes['a'].message}}?", choices: [{ id: "y", name: "y" }, { id: "n", name: "n" }] },
      { id: "c", kind: "command", name: "Run", command: "echo {{ input['x'] }}", cwd: "/w/{{bad path}}" },
    ],
  });
  assert.deepEqual(flowWarnings(everywhere).map((i) => i.path), ["project", "nodes[0].title", "nodes[1].command", "nodes[1].cwd"]);
  assert.match(flowWarnings(everywhere)[0].message, /^The flow's project has \{\{project\}\}/);
  assert.deepEqual(validateFlow(flow("{{nodes['x'].message}}")), [], "a warning, not a validation error");
  assert.deepEqual(codes(flow("{{nodes['x'].message}}")), codes(flow("x")), "and not a readiness issue: the run still starts");
});

// #376: a subflow node takes only `flow`; the child gets the parent's inputs by name, so an `inputs` map does nothing.
test("flowWarnings names each unknown key on a subflow node, and says how a subflow gets its inputs (#376)", () => {
  const calling = (node: Record<string, unknown>) =>
    base({ start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "Call", flow: "child", position: { x: 0, y: 0 }, notes: "n", ...node } as Flow["nodes"][number]] });
  const warned = (f: Flow) => flowWarnings(f).filter((i) => i.code === "subflow_unknown_key");
  assert.deepEqual(warned(calling({})), []);
  const [inputs] = warned(calling({ inputs: { ticket: "{{input.issue}}" } }));
  assert.equal(inputs.path, "nodes[0].inputs");
  assert.match(inputs.message, /^"Call" has an "inputs" key, which Flows ignores: a subflow gets the parent's inputs by name, plus message\. /);
  assert.match(inputs.message, /declare an input with the same id/);
  const other = warned(calling({ prompt: "x", input: {} }));
  assert.deepEqual(other.map((i) => i.path), ["nodes[0].prompt", "nodes[0].input"]);
  assert.match(other[0].message, /^"Call" has a "prompt" key, which Flows ignores: besides its id, kind, name, position and notes, a subflow node reads only flow\.$/);
  assert.match(other[1].message, /a subflow gets the parent's inputs by name/, "input reads as an attempt to map inputs too");
  assert.deepEqual(flowWarnings(base({ start: ["a"], nodes: [{ ...agent("a"), inputs: {} } as Flow["nodes"][number]] })), [], "only subflow nodes");
  assert.deepEqual(flowWarnings({ ...calling({ inputs: {} }), nodes: "x" } as unknown as Flow), [], "an invalid flow gets its validation errors, not warnings");
});

// #408: render stops the run on a filter other than |sh and |raw, so readiness refuses the flow before it starts.
test("readiness names each unknown template filter by node and field, since it would stop the run (#408)", () => {
  const unknown = (f: Flow) => checkReadiness(f).filter((i) => i.code === "unknown_filter").map((i) => [i.path, i.message]);
  const prompt = (text: string) => base({ start: ["a"], nodes: [{ ...agent("a"), prompt: text }] });
  const [found, ...more] = unknown(prompt("Read {{input.x|shh}} and go."));
  assert.deepEqual(more, []);
  assert.equal(found[0], "nodes[0].prompt");
  assert.match(found[1], /^"a" has \{\{input\.x\|shh\}\} in its prompt: "\|shh" is not a template filter, so a run that reaches it stops there\. The filters are \|sh and \|raw\.$/);
  for (const ok of ["{{input.x|sh}}", "{{ input.x | raw }}", "{{input.x}}", "{{nodes['x'].message|shh}}"]) assert.deepEqual(unknown(prompt(ok)), [], ok);
  for (const bad of ["{{input.x|}}", "{{input.x|sh|raw}}", "{{message|SH}}"]) assert.deepEqual(unknown(prompt(bad)).map(([p]) => p), ["nodes[0].prompt"], bad);
  assert.equal(unknown(prompt("{{input.x|shh}} and {{input.x|shh}}")).length, 1, "one issue per template and field, not per use");

  const everywhere = base({
    project: "/work/{{input.repo|lower}}",
    start: ["h"],
    nodes: [
      { id: "h", kind: "human", name: "Ask", title: "OK {{nodes.a.message|trim}}?", choices: [{ id: "y", name: "y" }, { id: "n", name: "n" }] },
      { id: "c", kind: "command", name: "Run", command: "echo {{input.x|shh}}", cwd: "/w/{{input.dir|quote}}" },
    ],
    edges: [{ from: "h", exit: "y", to: "c" }],
  });
  assert.deepEqual(unknown(everywhere).map(([p]) => p), ["project", "nodes[0].title", "nodes[1].command", "nodes[1].cwd"]);
  assert.match(unknown(everywhere)[0][1], /^The flow's project has \{\{input\.repo\|lower\}\}: "\|lower" is not a template filter/);
  assert.deepEqual(flowWarnings(prompt("{{input.x|shh}}")), [], "a readiness issue, not a warning");
});

test("readiness reads templates with the same pattern render uses, so the two can't drift (#408)", () => {
  const interpreter = readFileSync(new URL("../src/runtime/interpreter.ts", import.meta.url), "utf8");
  assert.ok(interpreter.includes(`/${TEMPLATE_PATTERN}/g`), "render's pattern in src/runtime/interpreter.ts is TEMPLATE_PATTERN");
});
