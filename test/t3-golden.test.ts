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
// #163: so does babysit-ci's Push, after "Push this fix?"; its fix and write-up steps read CI logs and take the default.
test("every shipped agent step runs in approval-required by default, except Build and Push, which run after an approval", () => {
  const library = loadLibrary(join(root, "flows"));
  const modes = [...library.keys()].flatMap((id) => agentStepModes(id, library).filter((s) => s.flowId === id));
  assert.deepEqual(modes.filter((s) => s.mode !== "approval-required").map((s) => [`${s.flowId}/${s.nodeId}`, s.mode, s.from]), [
    ["babysit-ci/push", "full-access", "node"],
    ["implement-chain/build", "full-access", "node"],
  ]);
  const chain = library.get("implement-chain")!;
  assert.ok(chain.edges.some((e) => e.from === "approve-plan" && e.exit === "implement" && e.to === "build"), "Build follows the plan approval");
  // The Start dialog lists agentStepModes for the flow it starts, so it shows Push's full access and where it comes from.
  assert.deepEqual(agentStepModes("babysit-ci", library).filter((s) => s.flowId === "babysit-ci").map((s) => [s.nodeId, s.mode, s.from]), [
    ["fix", "approval-required", "default"],
    ["push", "full-access", "node"],
    ["report", "approval-required", "continued"],
  ]);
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
  assert.deepEqual(readers.sort(), ["babysit-ci/confirm", "babysit-ci/fix", "babysit-ci/report", "ci-gate/wait", "morning-digest/prs", "verify-ticket/verify"]);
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
  assert.match(compileFlow("ci-gate", library, "runner").source, /runShell\(signal, files, command, cwd, node\.timeout\)/);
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

// #163: babysit-ci may push (ADR-0005's one exception), but only behind its own "Push this fix?" each round.
// A step pushes or commits when a line of its prompt or command starts with the git command: "Never run git push" is a rule, not a push.
const writesGit = (n: { kind: string; prompt?: string; command?: string }) => /^\s*git (push|commit)\b/m.test(n.kind === "agent" ? n.prompt! : n.kind === "command" ? n.command! : "");

test("only babysit-ci's Push step commits or pushes, in every shipped flow and the subflows they run", () => {
  const library = loadLibrary(join(root, "flows"));
  const writers = [...library.values()].flatMap((f) => f.nodes.filter(writesGit).map((n) => `${f.id}/${n.id}`));
  assert.deepEqual(writers, ["babysit-ci/push"]);
  // ADR-0005 holds for the implement chain: nothing in it commits or pushes, and it is not a subflow of babysit-ci.
  assert.ok(!library.get("babysit-ci")!.nodes.some((n) => n.kind === "subflow" && n.flow !== "ci-gate"), "babysit-ci runs only ci-gate as a subflow");
});

test("babysit-ci: no path from a proposed fix to the push skips the \"Push this fix?\" Human step", () => {
  const flow = loadLibrary(join(root, "flows")).get("babysit-ci")!;
  const approval = flow.nodes.find((n) => n.id === "approve-push")!;
  assert.equal(approval.kind, "human");
  assert.equal(approval.kind === "human" && approval.title, "Push this fix?");
  const next = (id: string) => flow.edges.filter((e) => e.from === id).map((e) => e.to);
  // Every node reachable from `from` without passing through `blocked`.
  const reach = (from: string[], blocked: string) => {
    const seen = new Set<string>();
    for (const queue = from.filter((id) => id !== blocked); queue.length; ) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...next(id).filter((to) => to !== blocked));
    }
    return seen;
  };
  const pushers = flow.nodes.filter(writesGit).map((n) => n.id);
  assert.deepEqual(pushers, ["push"]);
  // With the approval taken out, the push can't be reached from the start or from any node that may change files,
  // so each visit of the fix step, every round, is followed by its own approval before a push.
  const editors = flow.nodes.filter((n) => n.kind === "agent" && n.id !== "push").map((n) => n.id);
  assert.deepEqual(editors.sort(), ["fix", "report"]);
  for (const from of [flow.start, ...editors.map((id) => [id])]) assert.ok(!reach(from, "approve-push").has("push"), `${from} reaches the push only through the approval`);
  // A Don't push discards the change and asks Try again or stop. Try again carries the person's note, which reaches the fix
  // step and never Push: from that question, too, the push is reachable only through a new approval and its re-check.
  const ask = flow.nodes.find((n) => n.id === "retry-or-stop")!;
  assert.ok(ask.kind === "human" && ask.choices.some((c) => c.id === "retry" && c.requireReason), "Try again asks for a note");
  assert.ok(!reach(["retry-or-stop"], "approve-push").has("push"), "the note reaches the push only through the approval");
  assert.ok(!reach(["retry-or-stop"], "recheck").has("push"), "the note reaches the push only through the re-check's fixed sentence");
  assert.ok(reach(["retry-or-stop"], "").has("fix"), "Try again goes back to the fix step");
  // Without the approval the push is still reachable through the loop, so the check above is not vacuous.
  assert.ok(reach(["approve-push"], "").has("push") && reach(["push"], "").has("fix"), "the loop runs fix, approval, push, then fix again");
  // Between the approval and the push there is only the command step that checks the staged change is still the approved one.
  const before = (id: string) => flow.edges.filter((e) => e.to === id);
  assert.deepEqual(before("push").map((e) => [e.from, e.exit]), [["recheck", "pass"]]);
  assert.deepEqual(before("recheck").map((e) => [e.from, e.exit]), [["approve-push", "push"]]);
  assert.equal(flow.nodes.find((n) => n.id === "recheck")!.kind, "command");
});

test("babysit-ci pushes only to the PR's own head branch, without --force, and only the commit just approved", () => {
  const flow = loadLibrary(join(root, "flows")).get("babysit-ci")!;
  const node = (id: string) => flow.nodes.find((n) => n.id === id)!;
  const push = node("push");
  assert.ok(push.kind === "agent");
  const runs = push.prompt.split("\n").filter((l) => /^git /.test(l));
  assert.deepEqual(runs, [
    'git commit -q -m "fix(ci): make the failing checks pass" -m "Approved in the agentflows babysit-ci flow."',
    'git push origin "HEAD:refs/heads/$(cat "$(git rev-parse --git-dir)/agentflows-babysit/branch")"',
  ]);
  assert.doesNotMatch(runs.join("\n"), /--force|\+HEAD|-f\b/);
  assert.match(push.prompt, /Never use --force, --force-with-lease, a `\+` refspec or another branch or remote\./);
  // The branch file holds the PR's head branch, and only after the PR is checked as open and from this repo, not a fork.
  const prepare = node("prepare");
  assert.ok(prepare.kind === "command");
  assert.match(prepare.command, /--json number,state,isCrossRepository,headRefName,headRefOid/);
  assert.match(prepare.command, /\[ "\$cross" = false \] \|\|/);
  assert.match(prepare.command, /printf '%s\\n' "\$branch" > "\$d\/branch"/);
  // Push gets the re-check's short output as its incoming message, never the diff or the CI logs.
  assert.ok(flow.edges.every((e) => e.to !== "push" || e.from === "recheck"));
  assert.doesNotMatch(push.prompt, /\{\{(message|nodes\.|input\.)/);
  // After the push, Confirm push checks one commit on top of the round's head, holding exactly the approved tree, now on origin.
  const confirm = node("confirm");
  assert.ok(confirm.kind === "command");
  for (const check of [/rev-parse 'HEAD\^'\)" = "\$\(cat "\$d\/head"\)"/, /rev-parse 'HEAD\^\{tree\}'\)" = "\$\(cat "\$d\/tree"\)"/, /git ls-remote origin "refs\/heads\/\$\(cat "\$d\/branch"\)"/])
    assert.match(confirm.command, check);
  assert.deepEqual(flow.edges.filter((e) => e.from === "confirm").map((e) => [e.exit, e.to]), [["pass", "gate"], ["fail", "push-failed"]]);
});

test("babysit-ci stops on pass, timeout, a Stop after a Don't push, after 3 rounds, or when there is nothing to push, and each ending says why", () => {
  const flow = loadLibrary(join(root, "flows")).get("babysit-ci")!;
  const ends = flow.nodes.filter((n) => n.kind === "end");
  assert.deepEqual(ends.map((n) => n.id).sort(), ["ci-timeout", "declined", "green", "no-fix", "push-failed", "setup-failed", "still-failing"]);
  for (const n of ends) assert.ok(n.kind === "end" && n.description, `${n.id} says why it ended`);
  const to = (from: string, exit: string) => flow.edges.find((e) => e.from === from && e.exit === exit)?.to;
  assert.equal(to("gate", "pass"), "green");
  assert.equal(to("gate", "timeout"), "ci-timeout");
  assert.equal(to("gate", "fail"), "rounds");
  assert.equal(to("approve-push", "dont-push"), "discard");
  assert.equal(to("discard", "pass"), "retry-or-stop");
  assert.equal(to("discard", "fail"), "declined");
  assert.equal(to("retry-or-stop", "retry"), "rounds");
  assert.equal(to("retry-or-stop", "stop"), "declined");
  assert.equal(to("rounds", "give-up"), "report");
  assert.equal(to("report", "done"), "still-failing");
  // The gate's first failure is the CI the run started with, and each later arrival follows a round (a pushed fix, or a
  // Try again after a Don't push), so the 4th arrival comes after 3 rounds.
  const rounds = flow.nodes.find((n) => n.id === "rounds")!;
  assert.ok(rounds.kind === "condition");
  assert.deepEqual(rounds.rules, [{ exit: "give-up", name: "3 rounds used", fromVisit: 4 }]);
  // The write-up continues the fix step's thread, so it sees every round, not just the last one.
  const report = flow.nodes.find((n) => n.id === "report")!;
  assert.ok(report.kind === "agent" && report.continueThreadOf === "fix");
  // ci-gate takes `timeout` from the parent's inputs by id.
  assert.deepEqual(flow.inputs.map((i) => i.id), ["project", "pr", "timeout"]);
});

// #163 review: a step with full access must not get text the PR's author or CI logs control as its incoming message.
// Each shipped full-access step is fed only by command steps whose success output is fixed text: no template value, and
// no `$` in any line that prints on the way to exit 0 (a failure line, `... || { echo ...; exit 1; }`, goes to an ending).
// The implement chain's Build is the documented exception: it gets the approved plan and review findings by design (ADR-0006).
test("every step that feeds a full-access step prints fixed text, so nothing from the PR or the logs reaches it", () => {
  const library = loadLibrary(join(root, "flows"));
  const fed: string[] = [];
  for (const flow of library.values())
    for (const n of flow.nodes) {
      if (n.kind !== "agent" || !n.runtimeMode || n.runtimeMode === "approval-required") continue;
      const id = `${flow.id}/${n.id}`;
      if (id === "implement-chain/build") continue;
      assert.doesNotMatch(n.prompt, /\{\{/, `${id} renders no value into its prompt`);
      for (const e of flow.edges.filter((x) => x.to === n.id)) {
        const from = flow.nodes.find((x) => x.id === e.from)!;
        assert.ok(from.kind === "command" && e.exit === "pass", `${id} is fed only by a command step's pass exit, not ${e.from}/${e.exit}`);
        assert.doesNotMatch(from.command, /\{\{/, `${flow.id}/${from.id} renders no value`);
        for (const line of from.command.split("\n").filter((l) => /^\s*(echo|printf)\b/.test(l))) assert.doesNotMatch(line, /\$/, `${flow.id}/${from.id} prints only fixed text: ${line}`);
        fed.push(`${flow.id}/${from.id} -> ${n.id}`);
      }
    }
  assert.deepEqual(fed, ["babysit-ci/recheck -> push"]);
});

// #482: on a GitHub Enterprise repo the digest searched as the person's github.com login and found nothing. The `me` input
// says what it wants, a blank one takes the login gh has for the origin's own host, and an empty result names whom it searched.
test("morning-digest takes the login from the origin's host and names the account and host it searched", () => {
  const digest = loadLibrary(join(root, "flows")).get("morning-digest")!;
  const me = digest.inputs.find((i) => i.id === "me")!;
  assert.ok(!me.required && !me.default, "a blank `me` is resolved by the step, not by a fixed default");
  assert.match(me.description ?? "", /GitHub login on this repo's host/);
  assert.match(me.description ?? "", /GitHub Enterprise/);
  const prompt = (id: string) => {
    const n = digest.nodes.find((x) => x.id === id)!;
    return n.kind === "agent" ? n.prompt : "";
  };
  const prs = prompt("prs");
  assert.match(prs, /`git remote get-url origin`/);
  assert.match(prs, /If <host> is not one of the hosts `gh auth status` lists, it may be an ssh alias[^\n]*`ssh -G <host>`/, "an alias with a dot, such as github.com-work, still resolves");
  assert.match(prs, /If there is no origin remote, start your message with `Could not read: no origin remote\.` and stop\./);
  assert.match(prs, /If that is blank, run `gh api user --hostname <host> --jq \.login`/);
  assert.match(prs, /Never take the login gh has for another host/);
  assert.match(prs, /Your first line is exactly one of:\n- `Searched <owner>\/<repo> on <host> as <login>\.`/);
  assert.match(prs, /`No open PRs in <owner>\/<repo> on <host>\.`/);
  assert.match(prs, /`gh pr list --repo https:\/\/<host>\/<owner>\/<repo> /, "the list is of the repo the first line names");
  assert.match(prs, /`PR list failed:`[^\n]*a failed read is not an empty repo/);
  assert.match(prs, /as no login: `/);
  assert.doesNotMatch(prompt("board"), /\{\{input\.me\}\}/, "a GitHub login is not an Azure Boards identity");
  assert.match(prompt("board"), /`@Me`/);
  assert.match(prompt("board"), /Start your message with `Board for <account>\.`/);
  assert.match(prompt("digest"), /names the account and host it searched/);
});
