import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_RUNTIME_MODE, failedExitWired, type Flow, type FlowSource, type RuntimeMode } from "../model/flow.ts";
import { checkReadiness, validateFlow, type Issue } from "../model/validate.ts";

const INTERPRETER = readFileSync(new URL("../runtime/interpreter.ts", import.meta.url), "utf8").split("// --- inline below ---\n")[1];

const RUNNER_SHELL = readFileSync(new URL("../runtime/runner-shell.js", import.meta.url), "utf8").split("// --- inline below ---\n")[1];

const swap = (source: string, from: RegExp, to: string, count: number) => {
  const found = source.match(new RegExp(from, "g"))?.length ?? 0;
  if (found !== count) throw new Error(`runner seam: expected ${count} of ${from} in interpreter.ts, found ${found}`);
  return source.replaceAll(new RegExp(from, "g"), to);
};

/** Built on the first runner compile, so drift in interpreter.ts fails runner compiles, not T3 ones. */
let runnerInterpreter: string | undefined;
const runnerInterpreterOf = () => {
  if (runnerInterpreter) return runnerInterpreter;
  const start = INTERPRETER.indexOf("const runShell = ");
  const end = INTERPRETER.indexOf("const render = ");
  if (start < 0 || end < start) throw new Error("runner seam: interpreter.ts no longer defines runShell before render");
  let source = INTERPRETER.slice(0, start) + RUNNER_SHELL + INTERPRETER.slice(end);
  source = swap(source, /Effect\.promise\(\(\) =>(\s*)runShell\(/, "Effect.promise((signal) =>$1runShell(signal, ", 2);
  if (!source.includes("const command = render(node.command, ")) throw new Error("runner seam: the command case no longer reads its node as `node`");
  return (runnerInterpreter = swap(source, /runShell\(signal, command, cwd\)/, "runShell(signal, command, cwd, node.timeout)", 1));
};

export class FlowIssues extends Error {
  readonly flowId: string;
  readonly issues: Issue[];
  constructor(flowId: string, issues: Issue[]) {
    super(`${flowId}: ${issues.map((i) => `${i.code} at ${i.path}: ${i.message}`).join("; ")}`);
    this.flowId = flowId;
    this.issues = issues;
  }
}

/** A folder of flows, and for a project, its folder of sim scripts. */
export type Layer = { dir: string; source: FlowSource; sims?: string };

/** A flow file that did not load: its id (or file name), where it is, and why. `inEffect` is the lower-layer file that
 * still loads under the same id, when this broken file would have overridden it (#260). */
export type InvalidFlow = { id: string; file: string; source: FlowSource; issues: Issue[]; inEffect?: { source: FlowSource; file: string } };

/** The warning for a broken file that a lower-layer flow stands in for, naming both files (#260). */
export const overrideWarning = (f: InvalidFlow) =>
  f.inEffect && `${f.file} (${f.source}) doesn't load, so the ${f.inEffect.source} flow "${f.id}" from ${f.inEffect.file} is used instead. Fix the file to use your version.`;

/** Every flow by id, with the layer and file each came from, and the files that did not load. */
export class Library extends Map<string, Flow> {
  readonly origins = new Map<string, { source: FlowSource; file: string }>();
  readonly invalid: InvalidFlow[] = [];
  sourceOf = (id: string) => this.origins.get(id)?.source;
  fileOf = (id: string) => this.origins.get(id)?.file;
  /** The built-in or personal file that holds an id, loaded or broken, so a project file may not take it (#129). */
  ownerOf = (id: string) => this.#fileWith(id, (s) => s !== "project");
  /** Any flow file that holds an id, from any layer, loaded or broken: a new flow may not take it (#206). */
  holderOf = (id: string) => this.#fileWith(id, () => true);
  /** The loaded file with an id, else the last broken one, from the layers `counts` lets in. The filter applies inside the
   * search of broken files too: a refused project file comes after the file it shadows, and must not hide it. */
  #fileWith(id: string, counts: (source: FlowSource) => boolean) {
    const hit = this.origins.get(id) ?? this.invalid.findLast((i) => i.id === id && counts(i.source));
    return hit && counts(hit.source) ? { source: hit.source, file: hit.file } : undefined;
  }
}

/** Why a project file is refused: its id is a built-in or personal flow's, which a repo may not replace (#129). */
const shadows = (kind: "flow" | "sim script", id: string, owner: { source: FlowSource; file: string }): Issue => ({
  code: "shadows",
  path: "id",
  message: `This project ${kind} uses the id "${id}", which ${owner.file} (${owner.source}) already has. A project cannot replace a built-in or personal flow, so it is not loaded; ${kind === "flow" ? "give the project flow its own id" : "a project sim script only drives the project's own flows"}.`,
});

/**
 * Reads the layers in order; personal wins an id clash with built-in. A project file may not take an id a lower layer
 * has: it is refused and listed in `invalid`, and the lower flow stays (#129); so is a project sim script for a flow
 * the project does not own. Any other flow file that does not load is listed in `invalid`. A valid flow from a lower
 * layer keeps its id, and the entry names it as `inEffect` so every surface can warn (#260); with none, the id is
 * missing, and the broken file explains why.
 */
export function loadLibrary(layers: string | Layer[]): Library {
  const library = new Library();
  for (const { dir, source, sims } of typeof layers === "string" ? [{ dir: layers, source: "built-in" as const }] : layers) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".flow.json")).sort()) {
      const file = join(dir, name);
      let flow: any;
      let issues: Issue[];
      try {
        flow = JSON.parse(readFileSync(file, "utf8"));
        issues = validateFlow(flow);
      } catch (e) {
        issues = [{ code: "unreadable", path: "", message: (e as Error).message }];
      }
      const id = typeof flow?.id === "string" && flow.id ? flow.id : name.replace(/\.flow\.json$/, "");
      const owner = source === "project" ? library.ownerOf(id) : undefined;
      if (owner) {
        library.invalid.push({ id, file, source, issues: [shadows("flow", id, owner)] });
        continue;
      }
      if (issues.length) {
        const lower = library.origins.get(id);
        if (lower && lower.source !== source) {
          library.invalid.push({ id, file, source, issues, inEffect: lower });
          continue;
        }
        library.delete(id);
        library.origins.delete(id);
        library.invalid.push({ id, file, source, issues });
        continue;
      }
      library.set(id, flow);
      library.origins.set(id, { source, file });
    }
    if (!sims || !existsSync(sims)) continue;
    for (const name of readdirSync(sims).filter((f) => f.endsWith(".sim.json")).sort()) {
      const id = name.replace(/\.sim\.json$/, "");
      const owner = library.origins.get(id);
      if (owner && owner.source !== source) library.invalid.push({ id, file: join(sims, name), source, issues: [shadows("sim script", id, owner)] });
    }
  }
  return library;
}

export const hashOf = (body: string) => createHash("sha256").update(body).digest("hex").slice(0, 16);

export const workflowName = (flowId: string) => `flow-${flowId}`;

/** The flow id a workflow name stands for: the inverse of `workflowName`, also for a bundled subflow (`flow-<root>--<id>`). */
export const flowIdOf = (workflow: string) => workflow.replace(/^flow-/, "").split("--").pop()!;

/** Subflows first, root last, each once. */
function bundleOrder(root: Flow, library: Map<string, Flow>): string[] {
  const order: string[] = [];
  const visit = (flow: Flow) => {
    for (const node of flow.nodes)
      if (node.kind === "subflow" && !order.includes(node.flow) && library.has(node.flow)) visit(library.get(node.flow)!);
    if (!order.includes(flow.id)) order.push(flow.id);
  };
  visit(root);
  return order;
}

/**
 * Retries and the failed exit (#74) catch a failed agent step inside the walker, which only the Flows runner is known to
 * allow; how T3 treats a failed step inside another step is untested, so a T3 compile refuses them.
 */
export function runnerOnly(flow: Flow): Issue[] {
  return flow.nodes.flatMap((node, i) => {
    if (node.kind !== "agent" && node.kind !== "command") return [];
    const at = `nodes[${i}]`;
    const out: Issue[] = [];
    if (node.retries || node.retryDelay)
      out.push({ code: "t3_no_retries", path: `${at}.${node.retries ? "retries" : "retryDelay"}`, message: `"${node.name}" sets retries, which only the Flows runner supports so far; run it there, or remove them to install in T3.` });
    if (node.kind === "agent" && failedExitWired(flow, node))
      out.push({ code: "t3_no_failed_exit", path: at, message: `"${node.name}" wires its failed exit, which only the Flows runner supports so far; run it there, or remove the wire to install in T3.` });
    return out;
  });
}

/**
 * Compiles a ready flow and its subflows into one workflow file, for T3 (default) or the Flows runner. On T3, agent nodes
 * that set no mode get `defaultMode`, since T3's own default is `full-access` (#127); the runner applies config.json's at
 * start, so its file leaves the mode to the host.
 */
export function compileFlow(flowId: string, library: Map<string, Flow>, engine: "t3" | "runner" = "t3", defaultMode: RuntimeMode = DEFAULT_RUNTIME_MODE): { fileName: string; source: string; hash: string } {
  const broken = library instanceof Library ? library.invalid : [];
  const root = library.get(flowId);
  if (!root) {
    const bad = broken.findLast((i) => i.id === flowId);
    if (bad) throw new FlowIssues(bad.file, bad.issues);
    throw new Error(`no flow "${flowId}"`);
  }
  const order = bundleOrder(root, library);
  for (const id of order) {
    const sub = library.get(id)!.nodes.find((n) => n.kind === "subflow" && !library.has(n.flow));
    const bad = sub?.kind === "subflow" && broken.findLast((i) => i.id === sub.flow);
    if (bad) throw new FlowIssues(bad.file, bad.issues);
    const issues = checkReadiness(library.get(id)!, library);
    if (engine === "t3") issues.push(...runnerOnly(library.get(id)!));
    if (issues.length) throw new FlowIssues(id, issues);
  }
  // Layout is editor state; leaving it out keeps the hash and version tied to behavior only.
  const flows = Object.fromEntries(
    order.map((id) => {
      const { startPosition, ...flow } = library.get(id)!;
      return [id, { ...flow, nodes: flow.nodes.map(({ position, notes, ...node }) => node) }];
    }),
  );
  const modeLine = `const DEFAULT_RUNTIME_MODE = ${engine === "t3" ? JSON.stringify(defaultMode) : "undefined"};`;
  const lines = [
    `import { ${engine === "t3" ? "exec" : "spawn"} } from "node:child_process";`,
    `const PREFIX = ${JSON.stringify(workflowName(flowId))};`,
    `const ORDER = ${JSON.stringify(order)};`,
    `const FLOWS = ${JSON.stringify(flows, null, 2)};`,
    modeLine,
    engine === "t3" ? INTERPRETER : runnerInterpreterOf(),
  ];
  const body = lines.join("\n");
  // On T3 the hash leaves out config.json's default mode: it applies only to agent threads not yet opened, so a changed
  // default rewrites the installed file without counting as a changed flow (no version raise, no personal copy). The
  // runner's mode line never changes, so its hash keeps covering the whole body, as the runner's integrity check expects.
  const hash = hashOf(engine === "t3" ? lines.filter((l) => l !== modeLine).join("\n") : body);
  const file = library instanceof Library && library.sourceOf(flowId) === "project" ? library.fileOf(flowId)! : `flows/${flowId}.flow.json`;
  const header = `// Generated by agentflows from ${file} (hash ${hash}). Edit the flow, not this file.\n`;
  return { fileName: `${workflowName(flowId)}.ts`, source: header + body, hash };
}

/** The project an installed workflow file was compiled from, or null for a personal or built-in flow. */
export const installedProject = (source: string) => /^\/\/ Generated by agentflows from (\/.+)\/\.agentflows\/flows\/[^/]+\.flow\.json \(hash /.exec(source)?.[1] ?? null;
