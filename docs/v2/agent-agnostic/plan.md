# Flows v2: agent agnostic

Status: plan, not approved. Decisions 1 to 9 in `decisions.md` are unconfirmed (accepted by Claude on Adam's behalf). Source spec: `docs/v2-agent-agnostic.md`.

## Problem statement

Flows runs only on T3 Code today: the compiler writes a T3 workflow file and T3's engine runs it. Someone with a single coding agent (only Claude Code, or only Copilot CLI) and no T3 cannot run a flow. Even with T3, a flow written for one provider fails or needs editing on a machine that has only the other one.

## Solution

Add a Flows runner that runs the same compiled flow without T3, and drive coding agents through one interface, ACP:
- Claude Code through `claude-agent-acp`, which the user installs.
- Copilot through `copilot --acp`.
- Any other ACP agent through the same code, once it is listed in `agents.json`.

Three things stay as they are:
- **The walker:** `src/runtime/interpreter.ts` remains the only implementation of flow semantics.
- **The runner's origin:** it is grown from `src/sim/fakeT3.ts`.
- **The simulator:** it becomes the runner with a sim backend, so tests exercise the real runner.

T3 stays the default engine wherever it is configured.

## User stories

1. As a user with only Claude Code, I open the editor, build a flow and see readiness, so I know it can run here.
2. As a user with only Copilot, I run a flow written for Claude. The Start dialog asks once what to run Claude's steps on and remembers my answer on this machine.
3. As a user without T3, I watch a run live on the canvas and answer Human steps there.
4. As a user, I cancel a run. Agent turns stop and command processes die. The run shows `cancelled` with my reason.
5. As a user, I restart the Flows server mid-run and the run keeps going.
6. As a user, I see per-step tokens, cost where the agent reports it, the model that actually ran, a transcript and what the step produced.
7. As a user with T3, my flows keep running on T3 as today. I can switch a single run to the runner.
8. As a flow author, I set `runtimeMode: approval-required` on a node, and the agent's permission requests appear as questions on the canvas.
9. As a user, readiness warns me when a prompt names a skill the chosen agent lacks.
10. As a user without this repo, I start Flows against my own folder of flows.

## Implementation decisions

**Runner process**
- One detached process per run. It owns `.runs/<runId>/lock`, which holds the pid and start time.
- A second runner refuses a run whose lock is held. A runner takes over a stale lock, meaning one whose pid is dead.
- The server starts runners and watches `.runs`. It never runs a flow itself.

**Journal**
- `log.jsonl` is the record and is append-only.
- `run.json` is a cache, written through a temp file and a rename, and rebuilt from the log when torn.
- `run.json` keeps the `t3 workflow show --json` shape. On top of it the run gets `engine` and each step gets `usage`, `sessionId` and the model that actually ran.

**Flow snapshot**
- The compiled flow and its hash are saved in the run folder at start.
- Resume uses that snapshot, never the current flow file.

**Resume after a crash**
- A run with no `endedAt` and no live lock is resumed from its journal.
- Completed steps replay. A step left running is redone.
- For an agent step, the runner first resumes the agent session (`session/resume`, or `session/load` for Copilot) and asks only for `submit_output`. It starts the step again only if that fails.

**Command seam**
- The generated header defines `runShell`, and the walker calls it.
- T3 output keeps the current exec version.
- Runner output gets a version that starts the command in its own process group, kills the group on cancel and applies the node timeout.

**Workflow loading**
- Loading stays serialized, because `loadWorkflowFile` sets a global `T3` before it awaits the import (`fakeT3.ts:198-202`).
- The sim backend keeps answer counts per script (`fakeT3.ts:131-134`).

**Agent seam**
- `AgentBackend` and `AgentSession`, as in spec D-v2-4, with two backends: `AcpBackend` and `SimBackend`.
- The correction loop lives once in the runner: up to two prompts, worded as T3's.
- Each agent step gets its own stdio MCP server exposing `submit_output`, with the node's exits as an enum. It is hand-written JSON-RPC, as in `research/v2-spike/submit-mcp.mjs`, so it adds no dependency.

**Cancel**
- Cancel interrupts the run, sends `session/cancel` to every open session and kills the command process groups.
- A result that lands after a user cancel is discarded.
- A result accepted after a timeout cancel completes the step.
- The transcript keeps a late result either way.

**Timeouts and concurrency**
- A step's node `timeout` applies. An agent step without one defaults to 45 minutes.
- At most 3 agent steps run at once across all runs. Both defaults are editable in Settings.
- The clock starts when the step's session opens, and correction prompts count against it.
- On timeout, the session is cancelled, the step fails and the run pauses.
- Steps waiting for a slot show "Queued" on the canvas.

**Permissions**
- A node with no `runtimeMode` uses the per-machine Settings default, which starts at `full-access`.
- `full-access`, `auto` and `auto-accept-edits` approve requests.
- `approval-required` turns each request into a canvas question with a notification.
- Unknown request kinds are refused.

**Agent config**
- `agents.json` lives under the Flows root, per machine and gitignored. Its default entries:
  - `claude`: `["claude-agent-acp"]`, alias `claudeAgent`.
  - `copilot`: `["copilot", "--acp"]`, alias `acpRegistry_github_copilot`.
- The aliases map the T3 instance ids used in flow files, so existing flows run unchanged.
- Detection checks that the command exists and that a session opens. The result shows in Settings.

**Model selection**
- The runner resolves `instanceId` through the aliases.
- If the provider is missing or the model is not offered, readiness warns and the Start dialog asks what to run those steps on.
- The answer is saved per machine, in a gitignored substitutions file keyed by provider and model.
- Options are mapped by meaning (`effort` to `reasoning_effort`). Options the target lacks are dropped and listed in the step inspector.

**Engine**
- T3 runs flows by default when `AGENTFLOWS_T3_CLI` is set. Otherwise the runner runs them.
- The Start dialog has a per-run switch. The run list tags each run with its engine.
- "Install in T3" is hidden when there is no T3 CLI.

**Without T3**
- Usage comes from the journal: tokens for every agent, cost only where the agent reports it (USD for Claude, "n/a" for Copilot).
- PRs come from "Produced:" lines.
- The transcript comes from `steps/<name>.jsonl`, with a copyable resume command.

**Skill readiness**
- A non-blocking warning, computed from each agent's skill folders.
- It fires only when a prompt names a skill that exists for some agent on this machine but not for the step's agent.

**Flows root**
- `flows/`, `sims/`, `.runs/`, `agents.json` and the substitutions file live under a root that can be set at startup.
- The default stays the repo folder (`src/cli.ts:11`).

**Dependencies**
- None added. `claude-agent-acp` is installed by the user, and the README names version 0.113.0.

## Testing decisions

- Test behaviour through the runner's public entry points: start a run, read `run.json` and `log.jsonl`, write answers, cancel. Do not test internals.
- The existing `test/sim.test.ts` and `test/runs.test.ts` move onto the runner with `SimBackend` and must pass unchanged in what they assert.
- New runner tests:
  - A torn `run.json` is rebuilt from the log.
  - A held lock refuses a second runner, and a stale lock is taken over.
  - A resumed run uses the snapshot after the flow file is edited.
  - A kill and restart mid-run resumes.
  - Cancel kills a long command process group.
  - A node timeout fails the step and pauses the run.
  - A concurrency of 3 queues a fourth agent step.
  - A late result after a user cancel is discarded, and one after a timeout completes the step.
- `AcpBackend` gets one contract test per agent (Claude and Copilot) that opens a session in a scratch git repo, gets an accepted `submit_output`, and records usage. It is opt-in because it needs a signed-in agent, and it runs on each adapter upgrade.
- Permission policy is tested with a fake ACP agent that sends `session/request_permission` (approve, ask, refuse unknown).
- The walker test suite runs against both the runner and the T3 compile output (spec risk 6).
- Prior art: `test/sim.test.ts` for running flows through the fake host; `research/v2-spike/acp-run.mjs` for the ACP exchange.

## Out of scope

- Moving flows to a per-project folder or `~/.flows/`.
- Bundling `claude-agent-acp`.
- Copilot premium-request cost.
- Answering from T3's Workflows page or phone when the runner is used.
- Isolating agents from the user's own instruction files (spec risk 2).
- Windows.
- Changing flow semantics in the walker beyond the `runShell` seam.

## Further notes

- Spec text to update when this is approved:
  - D-v2-2: allow the `runShell` seam.
  - Section 2: add the runner process model.
  - D-v2-3 #8 and risk 3: the full-access Settings default.
  - D-v2-3 #5: the late-cancel rule.
  - Milestones 4 and 5: the `.gitignore` entries and the settable root.
- The uncommitted change to `flows/implement-chain.flow.json` (PR draft on Copilot) will trigger the skill warning; that is expected.
- A redone agent step may repeat file edits, the same as on T3.

## Steps

Each step is done only when `npm test` passes.

1. **Runner core with the sim backend.**
   - Touches: new `src/runner/` (from `src/sim/fakeT3.ts`), `src/sim/run.ts`, `src/server/server.ts` (start runners as detached processes; watch `.runs`), `src/cli.ts` (a `run` subcommand the server spawns), `test/sim.test.ts`, `test/runs.test.ts`, new `test/runner.test.ts`.
   - Covers: atomic journal, lock, snapshot, resume, cancel, timeouts, concurrency, serialized loading.
   - Done when: all current tests pass on the runner, and the new runner tests above pass, including kill and restart mid-run.
2. **Command seam.**
   - Touches: `src/compiler/compile.ts` (header defines `runShell` per engine), `src/runtime/interpreter.ts` (call the header's `runShell`), `test/runner.test.ts`.
   - Done when: T3 compile output still uses exec with the 30-minute limit; on the runner, cancel kills a running command group and the node timeout fails the step.
3. **AcpBackend.**
   - Touches: new `src/runner/acp.ts` (JSON-RPC client, session open, resume and load, cancel, usage and transcript capture), new `src/runner/submitMcp.ts`, the correction loop in `src/runner/`, the permission policy, new opt-in `test/acp.contract.test.ts`, and a fake ACP agent under `test/`.
   - Done when: one agent step runs on Claude and on Copilot in a scratch repo and is journaled with usage and transcript; the permission tests pass; the late-cancel rule is tested.
4. **Workspaces and threads.**
   - Touches: `src/runner/` (git worktree creation and cleanup; `continueThreadOf` through resume or load).
   - Done when: the implement chain's build loop keeps its context on both agents, and a clean worktree is removed when the run ends.
5. **Agent config and model selection.**
   - Touches: new `src/runner/agents.ts` (`agents.json`, aliases, detection, the substitutions file), `src/model/validate.ts` (readiness warnings for a missing provider or model, and the skill note), `web/src/App.tsx` (Start dialog substitution and engine switch), `web/src/Inspector.tsx` (dropped options, model that ran), `.gitignore` (`agents.json`, the substitutions file), `test/validate.test.ts`.
   - Done when: `two-axis-review` runs with only Claude and shows the substitution on the run; the skill warning fires on the Copilot PR draft step.
6. **Server, canvas and root.**
   - Touches: `src/server/server.ts` (engine choice, run list from `.runs` with an engine tag, usage and PRs from the journal when there is no T3, runner cancel, Install in T3 hidden without a T3 CLI), `src/cli.ts` (settable root), `web/src/App.tsx`, `web/src/Inspector.tsx`, `web/src/api.ts` (transcript panel, Queued state, cost "n/a"), `README.md` (install `claude-agent-acp` 0.113.0, root setting).
   - Done when: every row of spec section 6 shows its without-T3 behaviour in a browser, and Flows starts against a folder outside this repo.
7. **Hardening and live proof.**
   - Touches: no new files; fixes only where these runs fail.
   - Done when: a `kill -9` of the runner mid-step resumes; the implement chain runs live with only Claude and with only Copilot and ends at "Approved to ship" with nothing committed.

Implement it?
