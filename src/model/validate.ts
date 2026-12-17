import { exitsOf, isRuntimeMode, joinSources, RUNTIME_MODES, type Flow, type FlowNode, type SubflowNode } from "./flow.ts";

export type Issue = { code: string; path: string; message: string };

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const INPUT_ID = /^[a-zA-Z][a-zA-Z0-9_]*$/;
/** Keys every subflow call sets itself (src/runtime/interpreter.ts, `case "subflow"`), so an `inputs` map can't (#410). */
const WALKER_KEYS = new Set(["message", "worktree"]);
const KINDS = ["agent", "human", "command", "condition", "join", "subflow", "end"];
/** A skill name as the agents write it (lowercase letters, digits and dashes), optionally with its plugin: `pr`, `mattpocock-skills:pr`. */
const SKILL = /^(?:[a-z0-9][a-z0-9-]{0,63}:)?[a-z0-9][a-z0-9-]{0,63}$/;
const DURATION = /^\d+ (second|minute|hour|day|week)s?$/;
/** Each attempt of an agent step can take its whole timeout, so a few retries are already hours. */
export const MAX_RETRIES = 10;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/** A `skills` list (#45): skill names, each once. */
function checkSkillList(list: unknown, path: string, add: (c: string, p: string, m: string) => void) {
  if (list === undefined) return;
  if (!Array.isArray(list)) return add("invalid_skills", path, "skills is a list of skill names.");
  const seen = new Set<string>();
  list.forEach((name, i) => {
    if (!isStr(name) || !SKILL.test(name))
      return add("invalid_skill", `${path}[${i}]`, 'a skill name is lowercase letters, digits and dashes, optionally after its plugin: "pr" or "mattpocock-skills:pr".');
    if (seen.has(name)) add("duplicate_skill", `${path}[${i}]`, `skill "${name}" is listed twice.`);
    seen.add(name);
  });
}

/**
 * Structural validation: the document is well formed and every reference resolves inside it.
 * A flow that fails this cannot be saved.
 */
export function validateFlow(doc: unknown): Issue[] {
  const issues: Issue[] = [];
  const add = (code: string, path: string, message: string) => issues.push({ code, path, message });
  if (!isObj(doc)) return [{ code: "not_object", path: "", message: "A flow is a JSON object." }];
  const flow = doc as Flow;

  if (flow.format !== "agentflows/v1") add("format", "format", 'format must be "agentflows/v1".');
  if (!isStr(flow.id) || !ID.test(flow.id)) add("invalid_id", "id", "id is lowercase letters, digits and dashes, starting with a letter.");
  if (!isStr(flow.name) || !flow.name.trim()) add("name_required", "name", "name is required.");
  if (!Number.isInteger(flow.version) || flow.version < 1) add("invalid_version", "version", "version is a positive integer.");
  if (!Array.isArray(flow.inputs)) add("inputs_required", "inputs", "inputs is a list (may be empty).");
  if (!Array.isArray(flow.nodes)) add("nodes_required", "nodes", "nodes is a list.");
  if (!Array.isArray(flow.edges)) add("edges_required", "edges", "edges is a list.");
  if (!Array.isArray(flow.start)) add("start_required", "start", "start is a list of node ids.");
  if (issues.length) return issues;
  checkSkillList(flow.skills, "skills", add);

  const inputIds = new Set<string>();
  flow.inputs.forEach((input, i) => {
    if (!isObj(input) || !isStr(input.id) || !INPUT_ID.test(input.id)) {
      add("invalid_input", `inputs[${i}].id`, "an input id is letters, digits and underscores.");
    } else if (inputIds.has(input.id)) add("duplicate_input", `inputs[${i}].id`, `input "${input.id}" is listed twice.`);
    else inputIds.add(input.id);
  });

  const ids = new Set<string>();
  flow.nodes.forEach((node, i) => {
    const at = `nodes[${i}]`;
    if (!isObj(node)) return add("invalid_node", at, "a node is an object.");
    if (!isStr(node.id) || !ID.test(node.id)) add("invalid_node_id", `${at}.id`, "a node id is lowercase letters, digits and dashes.");
    else if (ids.has(node.id)) add("duplicate_node_id", `${at}.id`, `node id "${node.id}" is used twice.`);
    else ids.add(node.id);
    if (!KINDS.includes(node.kind)) add("invalid_kind", `${at}.kind`, `kind is one of ${KINDS.join(", ")}.`);
    if (!isStr(node.name)) add("name_required", `${at}.name`, "a node needs a name.");
    if (node.position !== undefined && !(isObj(node.position) && Number.isFinite(node.position.x) && Number.isFinite(node.position.y)))
      add("invalid_position", `${at}.position`, "position is { x, y } numbers.");
    checkNodeFields(node, at, add);
  });

  flow.start.forEach((id, i) => {
    if (!ids.has(id)) add("unknown_start", `start[${i}]`, `start names "${id}", which is not a node.`);
  });

  const seen = new Set<string>();
  flow.edges.forEach((edge, i) => {
    const at = `edges[${i}]`;
    if (!isObj(edge) || !isStr(edge.from) || !isStr(edge.exit) || !isStr(edge.to)) return add("invalid_edge", at, "an edge is { from, exit, to }.");
    if (!ids.has(edge.from)) add("unknown_edge_source", `${at}.from`, `"${edge.from}" is not a node.`);
    if (!ids.has(edge.to)) add("unknown_edge_target", `${at}.to`, `"${edge.to}" is not a node.`);
    const key = `${edge.from}/${edge.exit}->${edge.to}`;
    if (seen.has(key)) add("duplicate_edge", at, `edge ${key} is listed twice.`);
    seen.add(key);
  });
  return issues;
}

function checkNodeFields(node: FlowNode, at: string, add: (c: string, p: string, m: string) => void) {
  const exitList = (list: unknown, field: string) => {
    if (!Array.isArray(list)) return add("exits_required", `${at}.${field}`, `${field} is a list.`);
    const seen = new Set<string>();
    list.forEach((exit, j) => {
      if (!isObj(exit) || !isStr(exit.id) || !ID.test(exit.id) || !isStr(exit.name))
        return add("invalid_exit", `${at}.${field}[${j}]`, "an exit is { id, name } with a lowercase id.");
      if (seen.has(exit.id)) add("duplicate_exit", `${at}.${field}[${j}].id`, `exit "${exit.id}" is listed twice.`);
      seen.add(exit.id);
    });
  };
  const duration = (value: unknown, field: string) => {
    if (value !== undefined && !(isStr(value) && DURATION.test(value)))
      add("invalid_duration", `${at}.${field}`, 'a duration reads like "2 hours" or "30 minutes".');
  };
  const retrying = (n: { retries?: unknown; retryDelay?: unknown }) => {
    const r = n.retries;
    if (r !== undefined && !(typeof r === "number" && Number.isInteger(r) && r >= 0 && r <= MAX_RETRIES))
      add("invalid_retries", `${at}.retries`, `retries is a whole number from 0 to ${MAX_RETRIES}.`);
    duration(n.retryDelay, "retryDelay");
  };
  // Only an agent step runs a prompt that can rely on a skill (#45).
  const skills = (node as { skills?: unknown }).skills;
  if (node.kind === "agent") checkSkillList(skills, `${at}.skills`, add);
  else if (skills !== undefined && KINDS.includes(node.kind)) add("invalid_skills", `${at}.skills`, "only agent nodes take skills.");
  // Only a command step passes its incoming message on (#403).
  if (node.kind !== "command" && (node as { passMessage?: unknown }).passMessage !== undefined && KINDS.includes(node.kind))
    add("invalid_pass_message", `${at}.passMessage`, "only command nodes take passMessage.");
  switch (node.kind) {
    case "agent":
      retrying(node);
      if (!isStr(node.prompt)) add("invalid_prompt", `${at}.prompt`, "prompt is text.");
      exitList(node.exits, "exits");
      if (node.interactionMode !== undefined && !["default", "plan"].includes(node.interactionMode))
        add("invalid_mode", `${at}.interactionMode`, 'interactionMode is "default" or "plan".');
      if (node.runtimeMode !== undefined && !isRuntimeMode(node.runtimeMode))
        add("invalid_runtime_mode", `${at}.runtimeMode`, `runtimeMode is one of ${RUNTIME_MODES.map((m) => `"${m}"`).join(", ")}.`);
      if (node.model !== undefined && !(isObj(node.model) && isStr(node.model.instanceId) && isStr(node.model.model)))
        add("invalid_model", `${at}.model`, "model is { instanceId, model, options? }.");
      duration(node.timeout, "timeout");
      break;
    case "human":
      if (!isStr(node.title)) add("invalid_title", `${at}.title`, "title is text.");
      exitList(node.choices, "choices");
      duration(node.timeout, "timeout");
      break;
    case "command":
      if (!isStr(node.command)) add("invalid_command", `${at}.command`, "command is text.");
      if (node.passMessage !== undefined && typeof node.passMessage !== "boolean")
        add("invalid_pass_message", `${at}.passMessage`, "passMessage is true or false.");
      duration(node.timeout, "timeout");
      retrying(node);
      break;
    case "condition":
      if (!Array.isArray(node.rules)) add("rules_required", `${at}.rules`, "rules is a list.");
      else
        node.rules.forEach((rule, j) => {
          const rp = `${at}.rules[${j}]`;
          if (!isObj(rule) || !isStr(rule.exit) || !ID.test(rule.exit) || rule.exit === "otherwise")
            add("invalid_rule_exit", `${rp}.exit`, 'a rule exit is a lowercase id other than "otherwise".');
          if (rule.fromVisit !== undefined && !(Number.isInteger(rule.fromVisit) && rule.fromVisit >= 1))
            add("invalid_rule_visit", `${rp}.fromVisit`, "fromVisit is a whole number from 1.");
          if (rule.matches !== undefined) {
            try {
              new RegExp(rule.matches);
            } catch {
              add("invalid_rule_regex", `${rp}.matches`, "matches is not a valid regular expression.");
            }
          }
        });
      break;
    case "subflow":
      if (!isStr(node.flow) || !ID.test(node.flow)) add("invalid_subflow", `${at}.flow`, "flow is the id of another flow.");
      if (node.inputs === undefined) break;
      if (!isObj(node.inputs) || Object.entries(node.inputs).some(([id, value]) => !INPUT_ID.test(id) || !isStr(value)))
        add("invalid_subflow_inputs", `${at}.inputs`, 'inputs maps a subflow input id (letters, digits and underscores) to text, such as { "ticket": "{{input.issue}}" }.');
      else
        for (const id of Object.keys(node.inputs).filter((k) => WALKER_KEYS.has(k)))
          add(
            "invalid_subflow_inputs",
            `${at}.inputs.${id}`,
            `"${isStr(node.name) ? node.name : node.id}" maps "${id}", which every subflow call sets itself: message is the incoming message, and worktree is the run's worktree. Remove it from inputs.`,
          );
      break;
  }
}

/**
 * Readiness: a saved flow may be unfinished; these gaps block starting a run.
 * `library` holds every flow by id, for subflow checks.
 */
export function checkReadiness(flow: Flow, library: Map<string, Flow> = new Map()): Issue[] {
  const issues = validateFlow(flow);
  if (issues.length) return issues;
  const add = (code: string, path: string, message: string) => issues.push({ code, path, message });
  const byId = new Map(flow.nodes.map((n) => [n.id, n] as const));
  const pathOf = (id: string) => `nodes[${flow.nodes.findIndex((n) => n.id === id)}]`;
  const lib = new Map(library).set(flow.id, flow);
  const out = (id: string) => flow.edges.filter((e) => e.from === id);

  // render stops the run on a filter other than |sh and |raw (#408), so a typo such as {{x|shh}} blocks the start here.
  const filters = (text: unknown, path: string, who?: string, field = path.split(".").at(-1)) => {
    for (const { whole, filter } of unknownFilters(text))
      add(
        "unknown_filter",
        path,
        `${who ? `${who} has ${whole} in its ${field}` : `The flow's project has ${whole}`}: "|${filter}" is not a template filter, so a run that reaches it stops there. The filters are |sh and |raw.`,
      );
  };
  filters(flow.project, "project");

  if (flow.start.length === 0) add("start_required", "start", "Wire the flow input to at least one node.");
  flow.start.forEach((id, i) => {
    const kind = byId.get(id)?.kind;
    if (kind === "join" || kind === "end") add("invalid_start", `start[${i}]`, `A run cannot start at a ${kind} node.`);
  });

  for (const node of flow.nodes) {
    const at = pathOf(node.id);
    if (!node.name.trim()) add("name_required", `${at}.name`, "Give the node a name.");
    const exits = exitsOf(node, lib);
    const who = `"${node.name}"`;
    if (node.kind === "agent") filters(node.prompt, `${at}.prompt`, who);
    if (node.kind === "human") filters(node.title, `${at}.title`, who);
    if (node.kind === "command") {
      filters(node.command, `${at}.command`, who);
      filters(node.cwd, `${at}.cwd`, who);
    }
    if (node.kind === "subflow") for (const [id, value] of mappedInputs(node)) filters(value, `${at}.inputs.${id}`, who, `"${id}" input`);
    for (const edge of out(node.id)) {
      if (!exits.some((x) => x.id === edge.exit))
        add("unknown_exit", `edges[${flow.edges.indexOf(edge)}].exit`, `"${node.name}" has no exit "${edge.exit}".`);
    }
    switch (node.kind) {
      case "agent":
        if (!node.prompt.trim()) add("prompt_required", `${at}.prompt`, `"${node.name}" needs a prompt.`);
        if (node.exits.length === 0) add("exit_required", `${at}.exits`, `"${node.name}" needs at least one exit.`);
        if (!node.continueThreadOf && !flow.project) add("project_required", "project", "Set the flow's project so agents know where to work.");
        if (node.continueThreadOf) {
          const other = byId.get(node.continueThreadOf);
          if (!other || other.kind !== "agent")
            add("invalid_thread_source", `${at}.continueThreadOf`, `"${node.continueThreadOf}" is not an agent node.`);
          // A node that continues itself opens its thread on the first visit, so its own options apply there.
          else if (node.continueThreadOf !== node.id && (node.model || node.interactionMode || node.workspace || node.runtimeMode))
            add("thread_options_conflict", at, "A node that continues another agent node's conversation keeps that node's model, mode and workspace; remove them.");
        }
        break;
      case "human":
        if (!node.title.trim()) add("title_required", `${at}.title`, `"${node.name}" needs a question.`);
        if (node.choices.length < 2) add("choices_required", `${at}.choices`, `"${node.name}" needs at least two choices.`);
        break;
      case "command":
        if (!node.command.trim()) add("command_required", `${at}.command`, `"${node.name}" needs a command.`);
        for (const [field, label] of [["command", "command"], ["cwd", "working folder"]] as const)
          for (const path of barePlaceholders(node[field]))
            add(
              "bare_placeholder",
              `${at}.${field}`,
              `"${node.name}" puts {{${path}}} into its ${label} as shell code, so whoever writes that value can run their own commands. Write {{${path}|sh}} to pass it as one quoted word, or {{${path}|raw}} if it should run as shell code.`,
            );
        break;
      case "condition": {
        if (node.rules.length === 0) add("rules_required", `${at}.rules`, `"${node.name}" needs at least one rule.`);
        node.rules.forEach((rule, j) => {
          if (rule.fromVisit === undefined && rule.matches === undefined)
            add("rule_empty", `${at}.rules[${j}]`, `Rule "${rule.name}" needs fromVisit or matches.`);
        });
        for (const exit of exits)
          if (!out(node.id).some((e) => e.exit === exit.id))
            add("condition_output_unconnected", at, `Wire "${node.name}" exit "${exit.name}"; a condition must route every case.`);
        break;
      }
      case "join":
        if (joinSources(flow, node.id).length < 2) add("join_sources_required", at, `"${node.name}" needs wires from at least two nodes.`);
        if (out(node.id).length === 0) add("join_output_unconnected", at, `Wire "${node.name}"'s output.`);
        break;
      case "subflow": {
        const child = lib.get(node.flow);
        if (!child) add("subflow_missing", `${at}.flow`, `No flow "${node.flow}".`);
        else if (child.id === flow.id || reachesFlow(child, flow.id, lib, new Set()))
          add("subflow_cycle", `${at}.flow`, `"${node.flow}" would call this flow again.`);
        else if (!child.nodes.some((n) => n.kind === "end")) add("subflow_ending_required", `${at}.flow`, `"${node.flow}" has no end node.`);
        else
          for (const { via, input } of unsuppliedInputs(flow, node, child, lib))
            add(
              "subflow_input_missing",
              `${at}.flow`,
              via.length === 1
                ? `"${node.name}" calls "${via[0]}", which needs the input "${input}"; add an input "${input}" to this flow, or map "${input}" in the node's inputs, to pass it on.`
                : // via.at(-1) needs the input and via.at(-2) calls it directly: the gap is between those two.
                  `"${node.name}" calls "${via.join('", which calls "')}", which needs the input "${input}" that "${via.at(-2)}" doesn't declare or map.`,
            );
        // A mapped value for an input the child doesn't declare would be dropped (#410), most likely a typo or a removed input.
        if (child)
          for (const [id] of mappedInputs(node).filter(([id]) => !child.inputs.some((i) => i.id === id)))
            add(
              "subflow_input_unknown",
              `${at}.inputs.${id}`,
              `"${node.name}" maps "${id}", but "${child.id}" has no input "${id}"; ${child.inputs.length ? `its inputs are ${child.inputs.map((i) => `"${i.id}"`).join(", ")}` : "it has no inputs"}.`,
            );
        break;
      }
    }
  }

  const reachable = reach(flow, flow.start);
  for (const node of flow.nodes)
    if (!reachable.has(node.id)) add("unreachable", pathOf(node.id), `"${node.name}" cannot be reached from the start.`);

  // A loop made only of conditions and joins would spin without doing any work.
  for (const cycle of cyclesThrough(flow, (n) => n.kind === "condition" || n.kind === "join"))
    add("empty_cycle", pathOf(cycle[0]), `Loop ${cycle.join(" -> ")} has no work step.`);

  // A loop needs a condition (bounded by visits) or a person in it, so it cannot spin forever.
  for (const cycle of cyclesThrough(flow, (n) => n.kind !== "condition" && n.kind !== "human"))
    add("unbounded_loop", pathOf(cycle[0]), `Loop ${cycle.join(" -> ")} has no condition or human step to stop it.`);

  return issues;
}

/**
 * Warnings: shapes that pass validation and readiness, and so never stop a run, but that Flows does nothing with, so the
 * flow likely does not do what its author meant. `check` prints them. A flow that fails validateFlow gets none.
 */
export function flowWarnings(flow: Flow): Issue[] {
  if (validateFlow(flow).length) return [];
  const issues: Issue[] = [];
  const add = (code: string, path: string, message: string) => issues.push({ code, path, message });
  const templates = (text: unknown, path: string, who?: string, field = path.split(".").at(-1)) => {
    for (const shape of unrenderedTemplates(text))
      add(
        "unrendered_template",
        path,
        `${who ? `${who} has ${shape} in its ${field}` : `The flow's project has ${shape}`}, which Flows leaves as written: a template is {{message}}, {{input.<id>}}, {{nodes.<id>.message}} or {{nodes.<id>.exit}}, optionally with |sh or |raw.`,
      );
  };
  templates(flow.project, "project");
  flow.nodes.forEach((node, i) => {
    const at = `nodes[${i}]`;
    const who = `"${node.name}"`;
    switch (node.kind) {
      case "agent":
        templates(node.prompt, `${at}.prompt`, who);
        break;
      case "human":
        templates(node.title, `${at}.title`, who);
        break;
      case "command":
        templates(node.command, `${at}.command`, who);
        templates(node.cwd, `${at}.cwd`, who);
        break;
      case "subflow":
        for (const [id, value] of mappedInputs(node)) templates(value, `${at}.inputs.${id}`, who, `"${id}" input`);
        for (const key of Object.keys(node).filter((k) => !SUBFLOW_KEYS.has(k)))
          add(
            "subflow_unknown_key",
            `${at}.${key}`,
            key === "input"
              ? `${who} has an "input" key, which Flows ignores: to pass a value under another name, map it in "inputs", from the subflow's input id to a template such as "{{input.issue}}".`
              : `${who} has a "${key}" key, which Flows ignores: besides its id, kind, name, position and notes, a subflow node reads only flow and inputs.`,
          );
        break;
    }
  });
  return issues;
}

/** The keys a subflow node is read with (SubflowNode in flow.ts); the interpreter reads none of the others. */
const SUBFLOW_KEYS = new Set(["id", "kind", "name", "position", "notes", "flow", "inputs"]);

/**
 * The template shape render in src/runtime/interpreter.ts fills in, as a pattern body: path in group 1, filter in group 2.
 * The interpreter is copied into each generated file and can't import it, so test/validate.test.ts checks that its
 * pattern is this one.
 */
export const TEMPLATE_PATTERN = String.raw`\{\{\s*([a-zA-Z0-9_.-]+)\s*(?:\|\s*([^}\s]*)\s*)?\}\}`;
const RENDERED = new RegExp(`^${TEMPLATE_PATTERN}$`);
/**
 * The distinct `{{…}}` in `text` that render leaves as written (#375): a shape its pattern doesn't match, such as
 * `{{nodes['x'].message}}`, or a path whose root isn't message, input or nodes. Each match starts at the last `{{` before
 * its `}}`, as render's does, so `{{{message}}}` and `{{ then {{message}}` aren't flagged. An unknown filter isn't
 * listed: render stops the run on it, so readiness reports it as `unknown_filter` instead (#408).
 */
const unrenderedTemplates = (text: unknown): string[] =>
  [...new Set([...(isStr(text) ? text : "").matchAll(/\{\{(?!\{)(?:(?!\{\{)[\s\S])*?\}\}/g)].map((m) => m[0]))].filter((whole) => {
    const path = RENDERED.exec(whole)?.[1];
    if (path === undefined) return true;
    const root = path.split(".")[0];
    return !(path === "message" || root === "input" || root === "nodes");
  });

/** The distinct templates in `text` whose filter render throws on (#408): any but |sh and |raw, an empty one included. */
const unknownFilters = (text: unknown): { whole: string; filter: string }[] => {
  const seen = new Map<string, string>();
  for (const m of (isStr(text) ? text : "").matchAll(new RegExp(TEMPLATE_PATTERN, "g")))
    if (m[2] !== undefined && m[2] !== "sh" && m[2] !== "raw") seen.set(m[0], m[2]);
  return [...seen].map(([whole, filter]) => ({ whole, filter }));
};

// A value an agent or a run's starter can steer: in a command it must say how it goes to the shell.
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const barePlaceholders = (text: unknown): string[] =>
  [...new Set([...(isStr(text) ? text : "").matchAll(PLACEHOLDER)].map((m) => m[1]))].filter(
    (path) => path === "message" || path.startsWith("input.") || path.startsWith("nodes."),
  );

function reach(flow: Flow, from: string[]): Set<string> {
  const seen = new Set<string>();
  const todo = [...from];
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of flow.edges) if (e.from === id) todo.push(e.to);
  }
  return seen;
}

function reachesFlow(flow: Flow, target: string, lib: Map<string, Flow>, seen: Set<string>): boolean {
  if (seen.has(flow.id)) return false;
  seen.add(flow.id);
  return flow.nodes.some(
    (n) => n.kind === "subflow" && (n.flow === target || (lib.has(n.flow) && reachesFlow(lib.get(n.flow)!, target, lib, seen))),
  );
}

type InputGap = { via: string[]; input: string };

/** A subflow node's `inputs` map as [child input id, template] pairs (#410); none when it is missing or malformed. */
const mappedInputs = (node: SubflowNode): [string, string][] =>
  isObj(node.inputs) ? Object.entries(node.inputs).filter((e): e is [string, string] => isStr(e[1])) : [];
/**
 * The inputs the subflow call `call` in `caller` supplies: the caller's declared inputs, the ids the node maps (#410),
 * plus `message`, which the interpreter passes into every subflow call (src/runtime/interpreter.ts, `case "subflow"`).
 * `worktree` is left out: it is passed only when the run has one, so a required `worktree` still needs declaring.
 */
const suppliedTo = (caller: Flow, call: SubflowNode) =>
  new Set(["message", ...caller.inputs.map((i) => i.id), ...mappedInputs(call).map(([id]) => id)]);
/**
 * The ids of `callee`'s required inputs that a call supplying `supplied` leaves out. A required input with a default
 * (an empty default is none, as in withDefaults) needs nothing: the call fills the default in (#282).
 */
const missingRequired = (callee: Flow, supplied: Set<string>) =>
  callee.inputs.filter((i) => i.required && !i.default && !supplied.has(i.id)).map((i) => i.id);
const chain = (gap: InputGap) => gap.via.join("\0");

/**
 * The required inputs a call from `caller` to `callee` leaves out, here or in any subflow `callee` calls in turn, with the
 * chain of flows from `callee` down to the one that needs it (#283). A subflow gets its direct caller's declared inputs, the
 * ids its node maps, and `message` (see `suppliedTo`), so each call is checked against its own caller only. An input that
 * every flow on the way declares or maps reaches the bottom; a gap is reported against the flow just above the one that needs it (`via.at(-2)`, or the
 * top-level flow when `via` has one entry). A required input with a default needs nothing from the caller: the call fills
 * the default in when the caller has no value for it (#282). `missingRequired` holds the rule for both this and `gapsBelow`.
 */
function unsuppliedInputs(caller: Flow, call: SubflowNode, callee: Flow, lib: Map<string, Flow>): InputGap[] {
  const direct = missingRequired(callee, suppliedTo(caller, call)).map((id) => ({ via: [callee.id], input: id }));
  const below = gapsBelow(callee, lib, new Map(), new Set()).map((g) => ({ via: [callee.id, ...g.via], input: g.input }));
  return [...direct, ...below];
}

/**
 * The gaps in the calls `flow` makes, and in theirs below, each chain starting at the flow `flow` calls. Each gap (a caller
 * that doesn't declare an input its callee needs) is reported once, with the shortest chain to it, ties broken by name: a
 * diamond (two flows calling one shared flow) reaches the same gap by more than one path, and which path the message names
 * must not depend on node order. Walking every path instead would also report the gap once per path, and stacked diamonds
 * have 2^n paths; `memo` keeps this to one visit per flow. `open` guards a cycle among library flows that doesn't pass
 * through the flow being checked. Every gap still reaches the top: a flow is walked in full the first time it is entered,
 * and its gaps rise through the callers on the way down to it. Only the memoized lists of flows on the cycle miss what
 * comes back round through it. No run gets that far anyway: every run compiles first, and compileFlow checks each flow
 * in the bundle, so a flow on the cycle refuses it with `subflow_cycle`.
 */
function gapsBelow(flow: Flow, lib: Map<string, Flow>, memo: Map<string, InputGap[]>, open: Set<string>): InputGap[] {
  const hit = memo.get(flow.id);
  if (hit) return hit;
  if (open.has(flow.id)) return [];
  open.add(flow.id);
  const best = new Map<string, InputGap>();
  const keep = (gap: InputGap) => {
    const key = [gap.via.at(-2) ?? flow.id, gap.via.at(-1), gap.input].join("\0");
    const held = best.get(key);
    if (!held || gap.via.length < held.via.length || (gap.via.length === held.via.length && chain(gap) < chain(held))) best.set(key, gap);
  };
  for (const n of flow.nodes) {
    const child = n.kind === "subflow" ? lib.get(n.flow) : undefined;
    if (!child || n.kind !== "subflow") continue;
    for (const id of missingRequired(child, suppliedTo(flow, n))) keep({ via: [child.id], input: id });
    for (const g of gapsBelow(child, lib, memo, open)) keep({ via: [child.id, ...g.via], input: g.input });
  }
  open.delete(flow.id);
  const found = [...best.values()].sort((a, b) => (chain(a) + "\0\0" + a.input < chain(b) + "\0\0" + b.input ? -1 : 1));
  memo.set(flow.id, found);
  return found;
}

/** Simple cycles that stay inside nodes matching `keep` (Johnson-lite DFS; flows are small). */
function cyclesThrough(flow: Flow, keep: (n: FlowNode) => boolean): string[][] {
  const nodes = flow.nodes.filter(keep).map((n) => n.id);
  const allowed = new Set(nodes);
  const found: string[][] = [];
  const keys = new Set<string>();
  for (const start of nodes) {
    const stack: string[] = [];
    const visit = (id: string) => {
      stack.push(id);
      for (const e of flow.edges) {
        if (e.from !== id || !allowed.has(e.to)) continue;
        if (e.to === start) {
          const key = [...stack].sort().join(",");
          if (!keys.has(key)) keys.add(key), found.push([...stack, start]);
        } else if (!stack.includes(e.to) && found.length < 20) visit(e.to);
      }
      stack.pop();
    };
    visit(start);
  }
  return found;
}
