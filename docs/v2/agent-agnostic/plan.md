# Flows v2: agent agnostic

Status: plan approved by Adam on 2026-12-02 (decisions 1 to 14 in `decisions.md`). Step 1 is done and on main; steps 2 to 8 are not started. Source spec: `docs/v2-agent-agnostic.md`. Testing: `testing.md`.

## Problem statement

Flows runs real agents only on T3 Code today: the compiler writes a T3 workflow file and T3's engine runs it. The Flows runner exists, but only with simulated agents. Someone with a single coding agent (only Claude Code, or only Copilot CLI) and no T3 cannot run a flow. Even with T3, a flow written for one provider fails or needs editing on a machine that has only the other one.

## Solution

Let the Flows runner drive real coding agents through one interface, ACP:
- Claude Code through `claude-agent-acp`, which the user installs.
- Copilot through `copilot --acp`.
- Any other ACP agent through the same code, once it is listed in the agent config.

Three things stay as they are:
- **The walker:** `src/runtime/interpreter.ts` remains the only implementation of flow semantics.
- **The runner:** `src/runner/` (milestone 1) is the engine without T3. Its host provides T3's primitives, so the same compiled file runs on both.
- **The simulator:** it is the runner with the sim backend, so tests exercise the real runner.

T3 stays the default engine wherever it is configured.

## User stories

1. As a user with only Claude Code, I open the editor, build a flow and see readiness, so I know it can run here.
2. As a user with only Copilot, I run a flow written for Claude. The Start dialog asks once what to run Claude's steps on and remembers my answer.
3. As a user without T3, I watch a run live on the canvas and answer Human steps there.
4. As a user, I cancel a run. Agent turns stop and command processes die. The run shows `cancelled` with my reason.
5. As a user, I restart the Flows server mid-run and the run keeps going.
6. As a user, I see per-step tokens, cost where the agent reports it, the model that actually ran, a transcript and what the step produced.
7. As a user with T3, my flows keep running on T3 as today. I can switch a single run to the runner.
8. As a flow author, I set `runtimeMode: approval-required` on a node, and the agent's permission requests appear as questions on the canvas.
9. As a user, readiness warns me when a prompt names a skill the chosen agent lacks.
10. As a user without this repo, I install agentflows and use it in my own project (packaging: publish-npm thread; per-project: `docs/per-project.md`).

## What main has today (checked 2026-12-02, origin/main 63f6132)

- **Runner core (step 1):** `src/runner/runner.ts` (one detached process per run, lock, snapshot `workflow.ts` plus `start.json` with its hash, spawn, cancel through `cancel.json`, orphans) and `src/runner/host.ts` (T3 primitives, append-only `log.jsonl`, `run.json` through temp file and rename, agent timeout 45 minutes, 3 agent slots under `.runs/slots`). Tests in `test/runner.test.ts`. Known limits are marked `shortcut:`.
- **Agent seam:** one call per agent step, `agent(call) -> { exit, message, thread }`. Only the sim backend (`src/sim/run.ts`) implements it, and `node src/cli.ts run <run>` always uses it.
- **Command steps:** `exec` with a fixed 30 minutes. A cancel ends the run, but the shell command keeps running.
- **Worktrees:** the walker already creates the flow-level worktree as an ordinary step (`flow.worktree`, used by the implement chain) and passes `workspace: existing_worktree` to agents, on both engines. `src/server/cleanup.ts` sweeps old worktrees.
- **Run-source seam:** `src/server/run-source.ts` serves list, detail, answer and cancel through adapters: `sim-runs.ts` (runner runs, source `"sim"`) and `t3-runs.ts`. A runner adapter for real agents plugs in here.
- **Model check:** `src/model/models.ts` (`checkModels`) checks model slugs against T3's provider caches. Without T3 there are no caches, so runner readiness needs the agent's own model list.

## Implementation decisions

**Runner process, journal, snapshot, resume:** as built in step 1 (decision 1). For an agent step left running, a resumed runner first resumes the agent session (`session/resume`, or `session/load` for Copilot) and asks only for `submit_output`; it redoes the step only if that fails.

**Command seam (decision 2)**
- The compiler swaps in a runner `runShell` for runner output: own process group, group killed on cancel, node `timeout` applied. T3 output keeps the `exec` version, byte for byte.
- Command nodes get an optional `timeout`, honoured by the runner only. A timed-out command ends with code 1 and a `[timed out after ...]` line, so it takes the `fail` exit.
- Prior art: the compile-time swap on `origin/flows-v2` (do not merge that branch; it predates main's runner and removes `flow.worktree`).

**Agent seam**
- `AgentBackend` and `AgentSession` as in spec D-v2-4 (open, prompt, updates, close), with two backends: `AcpBackend` and the sim backend.
- The correction loop lives once in the runner: up to two prompts, worded as T3's.
- Each agent step gets its own stdio MCP server exposing `submit_output`, with the node's exits as an enum. Hand-written JSON-RPC, as in the spike's `submit-mcp.mjs`, so no dependency.

**Cancel and late results (decision 7)**
- Cancel sends `session/cancel` to every open session and kills command process groups.
- A result that lands after a user cancel is discarded. An accepted `submit_output` that lands after a timeout cancel, before the session stops, completes the step. The transcript keeps a late result either way.

**Timeouts and concurrency (decision 8):** 45 minutes and 3 slots as built; the clock starts with the slot; correction prompts count against it. Both values become readable from the user `config.json` (`shortcut:` no Settings screen).

**Permissions (decision 5)**
- A node with no `runtimeMode` uses the per-user default, starting at `full-access`, shown plainly.
- `full-access`, `auto` and `auto-accept-edits` approve requests. `approval-required` turns each request into a canvas question with a notification. Unknown request kinds are refused.

**Agent config (decision 4)**
- `agents.json` defaults: `claude` runs `["claude-agent-acp"]` (alias `claudeAgent`); `copilot` runs `["copilot", "--acp"]` (alias `acpRegistry_github_copilot`). Aliases map the T3 instance ids in flow files, so flows run unchanged.
- Users install `claude-agent-acp` themselves; readiness names the tested version (0.113.0) and the install command when it is missing.
- Detection checks that the command exists and that a session opens, and records the models and modes the session offers.
- Location: the user data folder from the publish-npm thread; until that lands, the current root (`shortcut:`). It fits the per-project plan: a project's `.agentflows/project.json` may later suggest a default agent and model, but per-user config and substitutions never go into a repo.

**Model selection (decision 6)**
- The runner resolves `instanceId` through the aliases.
- Readiness on the runner checks models against the detected agent's list (the runner counterpart of `checkModels`).
- If the provider is missing or the model is not offered, readiness warns and the Start dialog asks what to run those steps on. The answer is saved per user, keyed by provider and model, and applies to every flow.
- Options are mapped by meaning (`effort` to `reasoning_effort`); options the target lacks are dropped and listed in the step inspector. Each run records the model that actually ran.

**Engine (decision 3):** T3 by default when `AGENTFLOWS_T3_CLI` is set, the runner otherwise. The Start dialog has a per-run switch; each run is tagged with its engine and agent. "Install in T3" is hidden when there is no T3 CLI.

**Without T3:** usage from the journal (tokens for every agent; USD for Claude, "n/a" for Copilot, decision 10); PRs from "Produced:" lines; the transcript from `steps/<name>.jsonl` with a copyable resume command.

**Skill readiness (decision 9):** a non-blocking warning, computed from each agent's skill folders, only when a prompt names a skill that exists for some agent on this machine but not for the step's agent.

**Root and packaging:** owned by the publish-npm thread (branch `publish-npm`, `docs/publishing.md` section 0). v2 does not add its own root setting.

**Dependencies:** none added to agentflows.

## Testing decisions

See `testing.md` for layers, fixture repos, the playground and the matrix. In short:
- Test through the runner's public entry points: start a run, read `run.json` and `log.jsonl`, write answers, cancel.
- Every change: runner on the sim backend for all flows, runner on a fake ACP agent (no tokens), T3 compile output unchanged.
- Opt-in contract tests per agent (`npm run test:contract`) on each adapter or CLI upgrade.
- End to end runs of real flows against the local fixture repo and the GitHub playground, from a checklist, before a release and to close step 8.

## Out of scope

- The settable root, user data folder and `init` (publish-npm thread).
- Per-project `.agentflows/` (its own plan).
- Bundling `claude-agent-acp`.
- Codex (decision 14).
- Copilot premium-request cost.
- Answering from T3's Workflows page or phone when the runner is used.
- Isolating agents from the user's own instruction files (spec risk 2).
- Windows.
- Changing flow semantics in the walker beyond the `runShell` seam.

## Steps

Each step is done only when `npm run verify` passes. Steps 2, 3 and 7 can start now; the others wait on the steps named.

1. **Runner core with the sim backend.** Done (on main).
2. **Command seam** (#20). Blocked by nothing.
   - Runner `runShell` in its own process group, killed on cancel, node `timeout` on command nodes.
   - Done when: a runner test cancels a run during a long command and no process of its group survives; a command timeout takes the `fail` exit with the timeout line; T3 compile output of every shipped flow is unchanged.
3. **Session-level agent seam** (#21). Blocked by nothing.
   - Reshape `AgentBackend` into sessions; move the correction loop into the runner; the sim backend speaks the new seam and can script a rejected result.
   - Done when: all existing sim and runner tests pass unchanged in what they assert, and a sim test shows one rejected result followed by an accepted correction, and a third failure pausing the run.
4. **ACP backend on a fake agent** (#23). Blocked by 3.
   - JSON-RPC client, per-step `submit_output` MCP server, usage and transcript capture, cancel with the late-result rule, permission policy, session resume or load for a step redone after a crash.
   - Done when: `npm test` runs a flow on the fake ACP agent and journals usage and transcript; tests cover approve, ask and refuse-unknown permissions, both late-result cases, and a killed runner that resumes the session instead of redoing the step.
5. **Real agents from the CLI, with contract tests** (#24). Blocked by 4 and 7.
   - A CLI command that starts a runner run on a named agent, and opt-in `npm run test:contract` for Claude and Copilot against the local fixture.
   - Done when: the contract tests pass on both agents (session opens, `submit_output` accepted, usage recorded, cancel stops a turn, a new process continues the session), and a one-agent-step run is journaled on each.
6. **Workspaces and continued threads** (#26). Blocked by 5.
   - The runner honours `workspace` (root, worktree with base ref, existing worktree) and continues `continueThreadOf` through resume or load.
   - Done when: the implement chain's build loop keeps its context on both agents against the local fixture, with nothing committed.
7. **Fixture repo and playground seed** (#22). Blocked by nothing.
   - One template folder; `make-sample-repo.sh` builds the local repo from it; a seed and reset script for the playground.
   - Done when: the local repo builds and its `npm test` fails only on the seeded bugs; the seed script dry-run lists exactly the items in `testing.md` 2.1. Running it against the playground needs Adam's OK.
8. **Agent config and model selection** (#25). Blocked by 4.
   - Agent config with aliases and detection, runner model readiness, substitution in the Start dialog saved per user, option mapping, skill readiness note.
   - Done when: `two-axis-review` runs with only Claude configured and the run shows the substitution and the model that ran; the skill warning fires on the Copilot PR draft step.
9. **Server and canvas** (#27). Blocked by 6 and 8.
   - A runner adapter behind the run-source seam (engine and agent on each run), engine switch, usage and PRs from the journal, transcript panel, Queued state, cost "n/a", Install in T3 hidden without T3.
   - Done when: every row of spec section 6 shows its without-T3 behaviour in a browser.
10. **Hardening and live proof** (#28). Blocked by 2, 6, 7 (seeded playground) and 9.
    - Done when: a `kill -9` of the runner mid agent step resumes; the release cells in `testing.md` section 3 are recorded as passed, failed or skipped; the implement chain ends at "Approved to ship" with only Claude and with only Copilot, nothing committed.

Not a v2 step: the "use it in your own project" check (`testing.md` 2.3) runs once the publish-npm root split and the per-project plan land.
