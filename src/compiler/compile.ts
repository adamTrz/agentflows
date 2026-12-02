import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Flow } from "../model/flow.ts";
import { checkReadiness, validateFlow, type Issue } from "../model/validate.ts";

const INTERPRETER = readFileSync(new URL("../runtime/interpreter.ts", import.meta.url), "utf8").split("// --- inline below ---\n")[1];

// The Flows runner's runShell: the same result as T3's exec version, but in its own process group, which is killed
// when the step is interrupted (a run cancel) or the node timeout passes. T3 output keeps the exec version.
// shortcut: a runner that dies mid-command leaves its group running while the resumed run starts the command again; journal the pgid and kill it on resume when that bites.
const RUNNER_SHELL = `const runShell = (signal, command, cwd, timeout = "30 minutes") =>
  new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout = (stdout + d).slice(-8000)));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr = (stderr + d).slice(-8000)));
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    let timedOut = false;
    let timer;
    const arm = (left) => (timer = setTimeout(() => (left > 2 ** 31 - 1 ? arm(left - (2 ** 31 - 1)) : ((timedOut = true), kill())), Math.min(left, 2 ** 31 - 1)));
    arm(Duration.toMillis(timeout));
    signal.addEventListener("abort", kill, { once: true });
    if (signal.aborted) kill();
    let ended = false;
    const done = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
      child.stdout.destroy();
      child.stderr.destroy();
      const output = \`\${stdout}\${stderr}\`.slice(-8000);
      const line = \`[timed out after \${timeout}]\`;
      resolve(timedOut ? { code: 1, output: output && !output.endsWith("\\n") ? \`\${output}\\n\${line}\` : output + line } : { code, output });
    };
    child.on("error", (e) => ((stderr += e.message), done(1)));
    child.on("close", (code) => done(code ?? 1));
    // A process that left the group can hold the pipes open, so a killed command ends when the shell exits.
    child.on("exit", () => timedOut && done(1));
  });

`;

const swap = (source: string, from: string | RegExp, to: string, count: number) => {
  const found = source.match(new RegExp(from, "g"))?.length ?? 0;
  if (found !== count) throw new Error(`runner seam: expected ${count} of ${from} in interpreter.ts, found ${found}`);
  return source.replaceAll(new RegExp(from, "g"), to);
};

const RUNNER_INTERPRETER = (() => {
  const start = INTERPRETER.indexOf("const runShell = ");
  const end = INTERPRETER.indexOf("const render = ");
  if (start < 0 || end < start) throw new Error("runner seam: interpreter.ts no longer defines runShell before render");
  let source = INTERPRETER.slice(0, start) + RUNNER_SHELL + INTERPRETER.slice(end);
  source = swap(source, /Effect\.promise\(\(\) =>(\s*)runShell\(/, "Effect.promise((signal) =>$1runShell(signal, ", 2);
  return swap(source, /runShell\(signal, command, cwd\)/, "runShell(signal, command, cwd, node.timeout)", 1);
})();

export class FlowIssues extends Error {
  readonly flowId: string;
  readonly issues: Issue[];
  constructor(flowId: string, issues: Issue[]) {
    super(`${flowId}: ${issues.map((i) => `${i.code} at ${i.path}: ${i.message}`).join("; ")}`);
    this.flowId = flowId;
    this.issues = issues;
  }
}

export function loadLibrary(dir: string): Map<string, Flow> {
  const library = new Map<string, Flow>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".flow.json")).sort()) {
    const flow = JSON.parse(readFileSync(join(dir, file), "utf8"));
    const issues = validateFlow(flow);
    if (issues.length) throw new FlowIssues(file, issues);
    library.set(flow.id, flow);
  }
  return library;
}

export const hashOf = (body: string) => createHash("sha256").update(body).digest("hex").slice(0, 16);

export const workflowName = (flowId: string) => `flow-${flowId}`;

/** Subflows first, root last, each once. */
function bundleOrder(root: Flow, library: Map<string, Flow>): string[] {
  const order: string[] = [];
  const visit = (flow: Flow) => {
    for (const node of flow.nodes)
      if (node.kind === "subflow" && !order.includes(node.flow)) visit(library.get(node.flow)!);
    if (!order.includes(flow.id)) order.push(flow.id);
  };
  visit(root);
  return order;
}

/** Compiles a ready flow and its subflows into one workflow file, for T3 (default) or the Flows runner. */
export function compileFlow(flowId: string, library: Map<string, Flow>, engine: "t3" | "runner" = "t3"): { fileName: string; source: string; hash: string } {
  const root = library.get(flowId);
  if (!root) throw new Error(`no flow "${flowId}"`);
  const order = bundleOrder(root, library);
  for (const id of order) {
    const issues = checkReadiness(library.get(id)!, library);
    if (issues.length) throw new FlowIssues(id, issues);
  }
  // Layout is editor state; leaving it out keeps the hash and version tied to behavior only.
  const flows = Object.fromEntries(
    order.map((id) => {
      const { startPosition, ...flow } = library.get(id)!;
      return [id, { ...flow, nodes: flow.nodes.map(({ position, notes, ...node }) => node) }];
    }),
  );
  const body = [
    `import { ${engine === "t3" ? "exec" : "spawn"} } from "node:child_process";`,
    `const PREFIX = ${JSON.stringify(workflowName(flowId))};`,
    `const ORDER = ${JSON.stringify(order)};`,
    `const FLOWS = ${JSON.stringify(flows, null, 2)};`,
    engine === "t3" ? INTERPRETER : RUNNER_INTERPRETER,
  ].join("\n");
  const hash = hashOf(body);
  const header = `// Generated by agentflows from flows/${flowId}.flow.json (hash ${hash}). Edit the flow, not this file.\n`;
  return { fileName: `${workflowName(flowId)}.ts`, source: header + body, hash };
}
