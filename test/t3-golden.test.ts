import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compileFlow, loadLibrary } from "../src/compiler/compile.ts";
import { agentStepModes } from "../src/model/flow.ts";
import { checkSkills } from "../src/runner/agents.ts";

const root = new URL("..", import.meta.url).pathname;

// The hash covers the generated body except config.json's default-mode line, so a changed hash means changed flow
// behavior on T3, which `install` treats as a changed flow. Update test/fixtures/t3-hashes.json only when that is the intent.
test("T3 compile output of every shipped flow matches its golden hash", () => {
  const library = loadLibrary(join(root, "flows"));
  const golden: Record<string, string> = JSON.parse(readFileSync(join(root, "test/fixtures/t3-hashes.json"), "utf8"));
  assert.deepEqual(Object.fromEntries([...library.keys()].map((id) => [id, compileFlow(id, library).hash])), golden);
});

// Steps that take the ticket as given and work from what an earlier step read: the approved plan, the Spec reviewer's claims, the code check.
const worksFromEarlierSteps = ["implement-chain/build", "implement-chain/pr-draft", "two-axis-review/check-spec", "verify-ticket/report"];
// #219, #229: steps that read a GitHub issue through the trusted read (test/trusted-ticket-read.test.ts runs its command).
const trustedReaders = ["implement-chain/plan", "investigate-and-decide/investigate", "ticket-to-fix/triage", "two-axis-review/spec", "verify-ticket/verify"];

test("every shipped step that gets a ticket either reads it from the project's tracker or works from an earlier step", () => {
  const library = loadLibrary(join(root, "flows"));
  const readers: string[] = [];
  for (const flow of library.values())
    for (const n of flow.nodes) {
      if (n.kind !== "agent" || !/\{\{input\.(ticket|workItem)\}\}|gh issue view|az boards work-item/.test(n.prompt)) continue;
      const id = `${flow.id}/${n.id}`;
      if (worksFromEarlierSteps.includes(id)) continue;
      readers.push(id);
      const lines = n.prompt.split("\n");
      const line = (start: string) => lines.find((l) => l.startsWith(start)) ?? "";
      const github = line("- kind `github`:");
      const azure = line("- kind `azure`:");
      const fallback = line("- no file, or kind `none`:");
      assert.match(n.prompt, /`\{\{input\.project\}\}\/\.agentflows\/project\.json`/, `${id} reads the main checkout's project file`);
      assert.match(n.prompt, /`AB#12`; <(n|id)> below is the digits only/, `${id} says how to take the number`);
      assert.ok(github.includes("Read it with the trusted read below") && !github.includes("az "), `${id}: github maps to the trusted read`);
      assert.match(n.prompt, /The trusted read of a GitHub issue is this one command\.[^\n]*\n````sh\ngh api graphql --hostname <host> /, `${id} gives the trusted read command`);
      assert.match(azure, /no author association/, `${id} names the Azure gap`);
      assert.ok(/`az boards work-item show --id <(n|id)>/.test(azure) && /--org .*tickets\.url/.test(azure) && !azure.includes("gh "), `${id}: azure maps to az`);
      assert.ok(fallback.includes("`origin` remote") && fallback.includes("Any other host, or no remote: do not guess"), `${id}: the fallback never guesses`);
      assert.ok(fallback.includes("a `*.ghe.com` host") && fallback.includes("`gh auth status --hostname <host>` succeeds") && fallback.includes("--repo https://<host>/<owner>/<repo>"), `${id}: a GitHub Enterprise origin reads like github (#154)`);
      assert.ok(lines.some((l) => l.startsWith("If it is a link, read it with `gh` for github.com, a `*.ghe.com` host or another host gh is logged in to")), `${id}: a GitHub Enterprise link is read with gh (#154)`);
    }
  assert.deepEqual(readers.sort(), trustedReaders);
});

// #229: the trusted read covers a run only when every step it reaches, subflows included, reads the issue no other way.
test("no shipped step reads a GitHub issue raw, and the steps that work from an earlier read are told not to read the ticket", () => {
  const noRead = /Do not read the ticket yourself: take it from [^\n]*, and run no `gh issue view`, `gh api` or `az boards` call that reads the issue, the work item or their comments\./;
  for (const flow of loadLibrary(join(root, "flows")).values())
    for (const n of flow.nodes) {
      const id = `${flow.id}/${n.id}`;
      const text = n.kind === "agent" ? n.prompt : n.kind === "command" ? n.command : "";
      if (worksFromEarlierSteps.includes(id)) assert.match(text, noRead, `${id} reads no ticket itself`);
      const rest = text.replace(noRead, "").replace("no `gh issue view`, and no other `gh api` call on the issue or its comments", "");
      assert.doesNotMatch(rest, /gh issue view|--comments|repos\/[^ ]*\/issues/, `${id} reads no issue raw`);
    }
});

// #81: cheap models skip a PR-or-local-diff choice in a prompt.
test("no shipped step is told to choose between a PR and the local diff", () => {
  const library = loadLibrary(join(root, "flows"));
  for (const flow of library.values())
    for (const n of flow.nodes)
      if (n.kind === "agent" && /git (--no-pager )?diff/.test(n.prompt))
        assert.doesNotMatch(n.prompt, /\{\{input\.pr\}\}|gh pr (diff|view)/, `${flow.id}/${n.id}`);
  const review = library.get("two-axis-review")!;
  for (const n of review.nodes) {
    if (n.kind !== "agent") continue;
    assert.doesNotMatch(n.prompt, /gh pr|\{\{input\.pr\}\}|git (--no-pager )?(diff|status)/, `two-axis-review/${n.id} reads no change itself`);
    if (["check-standards", "check-spec", "verify-findings"].includes(n.id)) assert.match(n.prompt, /\{\{nodes\.change\.message\}\}/, n.id);
  }
});

// #95: a command step's values reach the shell as one quoted word, or run on purpose. Each value meant to run is listed here.
const runsAsGiven = ["implement-chain/verify {{input.verify|raw}}"];

test("every shipped command step quotes each value it is given with |sh, unless the value is a command it is meant to run", () => {
  const unquoted: string[] = [];
  for (const flow of loadLibrary(join(root, "flows")).values())
    for (const n of flow.nodes) {
      if (n.kind !== "command") continue;
      for (const [template] of n.command.matchAll(/\{\{[^}]*\}\}/g)) if (!/^\{\{\s*[a-zA-Z0-9_.-]+\s*\|\s*sh\s*\}\}$/.test(template)) unquoted.push(`${flow.id}/${n.id} ${template}`);
    }
  assert.deepEqual(unquoted.sort(), runsAsGiven);
});

// #92: a checker without this rule ran `git diff` on a clean clone of the PR.
// The checkers embed the change step's output; the two axes get it as their incoming message.
test("every shipped step that reviews the read change is told not to read it any other way", () => {
  const rule = "Do not read the change any other way: run no git or gh command that shows a diff, a commit or the pull request.";
  const axes = ["two-axis-review/standards", "two-axis-review/spec"];
  const given: string[] = [];
  for (const flow of loadLibrary(join(root, "flows")).values())
    for (const n of flow.nodes) {
      const id = `${flow.id}/${n.id}`;
      if (n.kind !== "agent" || !(n.prompt.includes("{{nodes.change.message}}") || axes.includes(id))) continue;
      given.push(id);
      assert.ok(n.prompt.includes(rule), `${id} carries the rule`);
    }
  assert.deepEqual(given.sort(), ["two-axis-review/check-spec", "two-axis-review/check-standards", "two-axis-review/spec", "two-axis-review/standards", "two-axis-review/verify-findings"]);
});

// #127: steps that read PR, ticket or board text ask before they act; only Build, after the plan is approved, opts into full access.
test("every shipped agent step runs in approval-required by default, except Build, which runs after the plan approval", () => {
  const library = loadLibrary(join(root, "flows"));
  const modes = [...library.keys()].flatMap((id) => agentStepModes(id, library).filter((s) => s.flowId === id));
  assert.deepEqual(modes.filter((s) => s.mode !== "approval-required").map((s) => [`${s.flowId}/${s.nodeId}`, s.mode, s.from]), [["implement-chain/build", "full-access", "node"]]);
  const chain = library.get("implement-chain")!;
  assert.ok(chain.edges.some((e) => e.from === "approve-plan" && e.exit === "implement" && e.to === "build"), "Build follows the plan approval");
  assert.ok(modes.some((s) => s.flowId === "two-axis-review" && s.nodeId === "standards" && s.mode === "approval-required" && s.from === "default"));
});

// #155: CI state reaches a flow through `agentflows checks`, one normalized line, never an agent's reading of the raw rollup.
test("no shipped step reads statusCheckRollup; the steps that report CI state read it with agentflows checks", () => {
  const readers: string[] = [];
  for (const flow of loadLibrary(join(root, "flows")).values())
    for (const n of flow.nodes) {
      const text = n.kind === "agent" ? n.prompt : n.kind === "command" ? n.command : "";
      // No exemption for any wording: a shipped step does not name the rollup at all, so neither a read nor a "you may read it" slips through.
      assert.doesNotMatch(text, /statusCheckRollup|check[-_]runs|commits\/\S*\/status/i, `${flow.id}/${n.id} names a raw CI field or API path`);
      const ci = /\bCI\b|\bcheck runs?\b|\bstatus checks?\b/.test(text);
      const viaChecks = /\bagentflows checks\b/.test(text);
      if (ci) assert.ok(viaChecks, `${flow.id}/${n.id} reports CI state without agentflows checks`);
      if (viaChecks) readers.push(`${flow.id}/${n.id}`);
    }
  assert.deepEqual(readers.sort(), ["ci-gate/wait", "morning-digest/prs", "verify-ticket/verify"]);
});

// #162: the CI gate a flow drops in as a subflow: read only, its inputs quoted for the shell, and three endings.
test("ci-gate waits with agentflows checks --wait and ends pass, fail or timeout", () => {
  const library = loadLibrary(join(root, "flows"));
  const gate = library.get("ci-gate")!;
  assert.deepEqual(gate.nodes.filter((n) => n.kind === "end").map((n) => n.id).sort(), ["fail", "pass", "timeout"]);
  assert.deepEqual(gate.inputs.map((i) => i.id), ["project", "pr", "timeout"]);
  const commands = gate.nodes.filter((n) => n.kind === "command");
  assert.deepEqual(commands.map((n) => n.command), ["agentflows checks {{input.pr|sh}} --wait --timeout {{input.timeout|sh}}"]);
  // The Flows runner passes a command node's timeout to runShell in place of its 30-minute default, so 7 hours applies there
  // and outlasts the 6h cap on --timeout: the wait always ends by itself first.
  assert.equal(commands[0].timeout, "7 hours", "the runner step timeout is over the 6h cap on --timeout");
  assert.match(compileFlow("ci-gate", library, "runner").source, /runShell\(signal, command, cwd, node\.timeout\)/);
  assert.match(compileFlow("ci-gate", library, "runner").source, /"timeout": "7 hours"/);
  // T3 ignores a step timeout and cuts a command step at 30 minutes, so the default wait must end before that.
  assert.match(compileFlow("ci-gate", library).source, /exec\(command, \{ cwd, timeout: 30 \* 60 \* 1000/);
  assert.equal(gate.inputs.find((i) => i.id === "timeout")!.default, "25m");
  assert.ok(gate.nodes.every((n) => n.kind === "command" || n.kind === "condition" || n.kind === "end"), "no agent step");
});

// #160: a step that names a skill still works when its agent lacks the skill, so it carries the skill's steps inline.
// What this guarantees: checkSkills reports skill_missing for exactly the pinned shipped steps, and each of them carries a
// fallback. It is not exhaustive: a prompt that names a skill without skill-ish wording (checkSkills's matcher wants
// "X skill", "skill X", "skills/X" or "/X") gets no note, so it is not checked here.
test("every shipped step that checkSkills says names a skill also says what to do without it", () => {
  const library = loadLibrary(join(root, "flows"));
  // checkSkills walks subflows too; each agent step here is checked alone as a one-step flow, and a step reached through a
  // subflow is still asked, because every subflow names a flow in this library and the loop below visits each of its nodes.
  for (const flow of library.values())
    for (const n of flow.nodes) if (n.kind === "subflow") assert.ok(library.has(n.flow), `${flow.id}/${n.id} runs ${n.flow}, a shipped flow`);
  // Every word in a shipped prompt is a skill that agent `holds-every-word` has and agent `lacks` does not. The config holds
  // only `lacks`, and `pick.agent` picks it, so no flow's own model is resolved and no other agent id can be read instead.
  // The folder label is only note text; "test-skill-folder" is not an agent id.
  const words = new Set([...library.values()].flatMap((f) => f.nodes.flatMap((n) => (n.kind === "agent" ? (n.prompt.match(/[\w{}.-]+/g) ?? []) : []))));
  const skills = { "holds-every-word": new Map([...words].map((w) => [w, "test-skill-folder"])), lacks: new Map<string, string>() };
  const config = { lacks: { command: ["lacks"] } };
  const naming: string[] = [];
  for (const flow of library.values())
    for (const n of flow.nodes) {
      if (n.kind !== "agent" || !checkSkills(flow.id, new Map([[flow.id, { ...flow, nodes: [n] }]]), config, skills, { agent: "lacks" }).length) continue;
      const id = `${flow.id}/${n.id}`;
      naming.push(id);
      assert.match(n.prompt, /skill( \([^)]*\))? if you have it; otherwise follow these steps:/, `${id} says what to do without the skill`);
      assert.doesNotMatch(n.prompt, /SKILL\.md|~\/\.\w+\/skills/, `${id} names no skill file to read instead`);
    }
  assert.deepEqual(naming.sort(), ["implement-chain/pr-draft", "investigate-and-decide/grill", "investigate-and-decide/investigate", "investigate-and-decide/write-up", "verify-ticket/device"]);
});
