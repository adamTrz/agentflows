// `agentflows flows [--json]` (#396): the flows a start can name, by layer, with what an agent needs to pick one.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { flowsText, listFlows } from "../src/flows-list.ts";
import { flowLayers, openHome } from "../src/home.ts";

const repo = join(import.meta.dirname, "..");

const flow = (id: string, extra: Record<string, unknown> = {}) => ({
  format: "agentflows/v1",
  id,
  name: `Flow ${id}`,
  version: 2,
  project: "/tmp",
  inputs: [],
  start: ["t"],
  nodes: [
    { id: "t", kind: "agent", name: "Think", prompt: "Think it over.", exits: [{ id: "done", name: "Done" }] },
    { id: "end", kind: "end", name: "Thought" },
  ],
  edges: [{ from: "t", exit: "done", to: "end" }],
  ...extra,
});

/** A data folder with personal flows and a project with project flows, over the package's built-ins. */
function setup() {
  const home = openHome(join(realpathSync(mkdtempSync(join(tmpdir(), "flows-home-"))), "data"));
  const project = realpathSync(mkdtempSync(join(tmpdir(), "flows-repo-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
  mkdirSync(join(project, ".agentflows", "flows"), { recursive: true });
  const write = (dir: string, f: { id: string }) => writeFileSync(join(dir, `${f.id}.flow.json`), JSON.stringify(f));
  write(home.flowsDir, flow("mine", { description: "Personal one.", inputs: [{ id: "ticket", description: "Ticket link", required: true }, { id: "base", default: "HEAD" }, { id: "note" }] }));
  write(join(project, ".agentflows", "flows"), flow("ours", { inputs: [{ id: "message" }] }));
  write(join(project, ".agentflows", "flows"), flow("unwired", { start: [] }));
  writeFileSync(join(project, ".agentflows", "flows", "broken.flow.json"), "{ not json");
  return { home, project };
}

test("listFlows gives each loaded flow's layer, inputs, readiness and whether it takes a brief, sorted by id", () => {
  const { home, project } = setup();
  const flows = listFlows(loadLibrary(flowLayers(home, project)));
  assert.deepEqual(
    flows.map((f) => f.id),
    [...flows.map((f) => f.id)].sort(),
  );
  const lib = loadLibrary(flowLayers(home, project));
  assert.ok(lib.invalid.some((f) => f.id === "broken"), "the fixture's broken flow failed to load");
  assert.ok(!flows.some((f) => f.id === "broken"), "a flow that failed to load is left out");
  assert.equal(flows.find((f) => f.id === "implement-chain")?.source, "built-in");
  assert.deepEqual(flows.find((f) => f.id === "mine"), {
    id: "mine",
    name: "Flow mine",
    version: 2,
    source: "personal",
    description: "Personal one.",
    inputs: [
      { id: "ticket", description: "Ticket link", required: true },
      { id: "base", description: "", required: false, default: "HEAD" },
      { id: "note", description: "", required: false },
    ],
    ready: true,
    takesBrief: true,
  });
  const ours = flows.find((f) => f.id === "ours")!;
  assert.equal(ours.source, "project");
  assert.equal(ours.takesBrief, false);
  assert.equal(flows.find((f) => f.id === "unwired")?.ready, false);

  const text = flowsText(flows);
  assert.match(text, /^mine v2 \(personal\) {2}Flow mine\n {2}Personal one\.\n {2}--input ticket=\.\.\. {2}\(required\) {2}Ticket link\n {2}--input base=\.\.\. {2}\(default "HEAD"\)\n {2}--input note=\.\.\. {2}\(optional\)$/m);
  assert.match(text, /^ours v2 \(project\) {2}Flow ours {2}\[takes no brief: has an input named message\]$/m);
  assert.match(text, /^unwired v2 \(project\) {2}Flow unwired {2}\[not ready: see agentflows check\]$/m);
  assert.match(flowsText([]), /No flows here/);
});

test("flows --json prints the same list for an agent, from the layers of --root and --project", () => {
  const { home, project } = setup();
  const out = execFileSync(process.execPath, [join(repo, "src", "cli.ts"), "flows", "--json", "--root", home.dir, "--project", project], { encoding: "utf8" });
  const parsed = JSON.parse(out);
  assert.deepEqual(Object.keys(parsed), ["flows"]);
  const flows = parsed.flows as ReturnType<typeof listFlows>;
  assert.deepEqual(flows, listFlows(loadLibrary(flowLayers(home, project))));
  assert.ok(flows.some((f) => f.id === "mine") && flows.some((f) => f.id === "ours"));
});
