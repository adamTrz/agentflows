# Flows v2 agent agnostic: decision log

Source spec: `docs/v2-agent-agnostic.md`. Plan: `plan.md`. Testing: `testing.md`. Spike: `research/v2-spike/` on branch `origin/flows-v2` (not on main).

Who decided: every decision below is Adam's. Decisions 1 to 9 and 12 to 14 were confirmed on 2026-12-02 ("all as recommended"); 10 and 11 were confirmed earlier. Items Adam has not decided are under "Still open" at the end.

Adam approved the plan on 2026-12-02; implementation started with #20, #21 and #22.

## 1. Where the runner runs

- Question: does the Flows runner run inside the Flows server process, or as its own process? (Before milestone 1, sim runs ran inside the server; since then `startSim` and the orphan restart in `src/server/server.ts` both call `spawnRunner`.)
- Answer: a separate detached process per run. It owns `.runs/<runId>/lock`. The server only watches `.runs`.
- Who: Adam (2026-12-02).
- Why: a server restart then kills neither the run nor its agent processes, so "a run survives a restart of the Flows server" holds without a resume. The canvas already reads run state from `.runs`.
- Turned down: in-process runner (every server restart becomes a crash resume that may redo a half-finished agent turn); one long-lived runner daemon for all runs (one crash stops every run, and it needs its own lifecycle).

## 2. Cancel and timeouts for command steps

- Question: command steps run inside the walker through `exec` with a fixed 30-minute timeout (`runShell` in `src/runtime/interpreter.ts`, with the `exec` import in the generated header in `src/compiler/compile.ts`). How does the runner cancel them and apply the node timeout?
- Answer: a header seam. The generated header defines `runShell`. T3 output keeps the current exec version. Runner output gets a version that starts the command in its own process group, kills the group on cancel and applies the node timeout. The walker is otherwise unchanged. Command nodes get an optional `timeout`, honoured by the runner only (T3 keeps its 30 minutes). Prior art: the compile-time swap on `origin/flows-v2`.
- Who: Adam (2026-12-02).
- Why: one function, one walker (D-v2-2 holds), and D-v2-3 items 5 and 6 become true for command nodes.
- Turned down: keep `exec` and document that command steps cannot be cancelled and always time out at 30 minutes; move commands into a new host primitive (T3 has no such primitive, so the T3 output would diverge).

## 3. Engine when T3 is present (spec 9.2)

- Question: with T3 configured, which engine runs a flow?
- Answer: T3 by default when the T3 CLI is configured (`AGENTFLOWS_T3_CLI`, read in `src/cli.ts`); the runner otherwise. The Start dialog has a per-run engine switch. Each run is tagged with its engine.
- Who: Adam (2026-12-02).
- Why: the existing T3 setup keeps working, including answers from T3's Workflows page and phone. The switch lets the runner be tried on real work.
- Turned down: always the runner (drops T3 features); always T3 when present (the runner stays untested on Adam's machine).

## 4. Shipping claude-agent-acp (spec 9.1)

- Question: bundle `@agentclientprotocol/claude-agent-acp` as a agentflows dependency, or have users install it?
- Answer: configure, not bundle. `agents.json` defaults to `claude-agent-acp` on PATH. The README names the tested version 0.113.0 and the install command. Readiness says when it is missing, with that command.
- Who: Adam (2026-12-02).
- Why: bundling is a dependency change and pulls in the Claude Agent SDK. The adapter churns (renamed once in November, 0.113.0 published three days before the check), so bundling means a agentflows release per adapter fix. Copilot needs nothing extra (`copilot --acp` is built in).
- Turned down: bundle a pinned version.

## 5. Permission policy (spec 9.5, extended)

- Question: (a) what does a node with no `runtimeMode` mean in the runner (T3 uses the user's T3 default, `research/t3code/apps/server/src/workflows/WorkflowAgentThreads.ts:217`)? (b) For `approval-required`, does a permission request become a canvas question or is it refused?
- Answer: (a) a per-user default in the user `config.json`, starting at `full-access` and shown plainly (`shortcut:` no Settings screen in v2). A flow that wants less sets `runtimeMode` on the node. (b) Approval-required requests become canvas questions (approve or deny, with the request text) plus a notification. Unknown request kinds are refused.
- Who: Adam (2026-12-02). Update 2026-12-03 (Adam): no Settings screen in v2; the default lives in `config.json`, per user. While a permission question is open, the agent timeout pauses (see decision 8).
- Why: none of the 8 files in `flows/` sets `runtimeMode`; they run on Adam's T3 default (`full-access`) today, and every agent step runs shell (tests, gh, az, git). A stricter default would turn each step into a string of approval questions. A refusal on approval-required would stall the agent with no way to recover.
- Turned down: (a) `auto-accept-edits` as the default (the first draft's recommendation); guessing approval-required from exit names like review or verify (fragile). (b) refuse every approval-required request.
- Superseded in part: (a)'s `full-access` starting default is now `approval-required` ([D14](../../../DECISIONS.md#d14-agent-steps-ask-before-they-act-unless-the-flow-or-the-user-opts-into-more-127), #127).

## 6. Remembering model substitutions (spec 9.4)

- Question: when a flow names a provider or model this machine lacks, where is the Start dialog's answer remembered?
- Answer: per user, in the user data folder (owned by the publish-npm thread), never in a project's committable `.agentflows/`, keyed by flow-file provider and model (for example `acpRegistry_github_copilot/gpt-6.1-terra` to `claude/opus`) and applied across all flows. The mappings are a hand-editable file in the user data folder, and the run page shows the substitutions it used (`shortcut:` no Settings screen in v2; a Settings screen is roadmap work). Each run records the model that actually ran.
- Who: Adam (2026-12-02). Update 2026-12-03 (Adam): hand-editable file instead of a Settings list.
- Why: flow files stay portable; one person's "I only have Claude" does not overwrite another's; one answer covers every flow.
- Turned down: write the mapping into the flow file; key it per flow.

## 7. A result that lands after cancel

- Question: a turn can end normally after `session/cancel` (`research/v2-spike/claude-acp.log:17`: `end_turn` 4.5 s after cancel). What happens to that result?
- Answer: on a user cancel of the run, discard it and mark the step cancelled. On a step timeout, an accepted `submit_output` that arrives before the session stops completes the step. The transcript keeps the late result either way.
- Who: Adam (2026-12-02).
- Why: a cancelled run must stay cancelled. A timeout exists to unstick a run, so a valid result that arrives as the timer fires is what the person wanted.
- Turned down: always discard; always journal the result as completed.

## 8. Agent timeout and concurrency (spec 9.3)

- Question: default timeout for an agent step without one, and how many agent steps run at once?
- Answer: 45 minutes and 3 agent steps across all runs (built in milestone 1). Editable in the user `config.json`, not a Settings screen, in v2 (`shortcut:` until someone asks for a screen). The clock starts when the step gets its agent slot, not while it is queued (wording aligned with the code on 2026-12-02; the intent, no clock while queued, is unchanged). Correction prompts count against the same clock (as T3 does, `workflowAgent.ts:370`). The clock pauses while a permission question from that step is open (Adam, 2026-12-03).
- Who: Adam (2026-12-02).
- Why: the slowest live agent step took 25 minutes under heavy load (section 11 of the v1 `SPEC.md`, `git show e642929:SPEC.md`). Three covers the shipped fan-out of two reviews plus a claim check.
- Turned down: no default timeout (keep the 30-minute "looks stuck" heuristic, `STUCK_MS` in `src/server/server.ts`); unlimited concurrency.

## 9. Skill readiness note (spec 9.7)

- Question: warn when a prompt names a skill the step's agent does not have?
- Answer: yes, a non-blocking readiness warning computed from each agent's known skill folders (spec section 3). It fires only when a prompt names a skill that exists for some agent on this machine but not for the step's resolved agent.
- Who: Adam (2026-12-02).
- Why: cheap, and it catches the real `pr-body` case. Matching only names that exist somewhere avoids false warnings on ordinary words.
- Known consequence, accepted: `flows/implement-chain.flow.json` (now committed) moves the PR draft step to Copilot (`gpt-6.1-terra`), so the warning fires on it today even though the step copes: it carries the pr-body steps inline for an agent without the skill (#160; before that it fell back to `~/.claude/skills/pr-body/SKILL.md`).
- Turned down: no check; a blocking error; detecting skills through an agent session.

## 10. Cost display

- Question: Claude reports USD over ACP; Copilot reports tokens but no cost over ACP. What do the canvas and Usage show?
- Answer: tokens for every agent. Cost only where the agent reports it over ACP: USD for Claude, "n/a" for Copilot. Never add USD and premium requests together.
- Who: Adam (before 2026-12-02).
- Why: there is no verified way to get Copilot's premium requests over ACP; a guessed cost is worse than none.
- Turned down: premium requests from the Copilot CLI usage file (not produced on the ACP path); an estimated cost.

## 11. Where flows live (spec 9.6, SPEC 10.5)

- Question: this repo's `flows/`, a per-project folder, or `~/.flows/`?
- Answer: unchanged for v2: `flows/` under the Flows root. The root becomes settable at startup, so a user without this repo can point Flows at any folder. `.runs/`, `agents.json` and the substitution file live under that root.
- Update 2026-12-02: the settable root now belongs to the publish-npm thread (user data folder, `--root`, `AGENTFLOWS_HOME`, `docs/publishing.md` section 0), and the per-project plan adds a committable `.agentflows/` per repo. v2 reads its agent config and substitutions from the user data folder once that lands; until then from the current root, marked `shortcut:`.
- Who: Adam (before 2026-12-02).
- Why: no other decision depends on it. A per-project or home layout is a separate product choice with its own migration.
- Checked: the root is hard-coded today (the `root` constant in `src/cli.ts`), so a settable root is new work.
- Turned down: per-project folder and `~/.flows/` for v2.

## 12. Test repos

- Question: run the end to end tests against a local generated repo, a GitHub repo, or both?
- Answer: both, from one template folder in this repo. The local repo (built by `scripts/make-sample-repo.sh`, no remote) serves `npm test`, the contract tests and implement chain runs. The private GitHub playground `adamTrz/agentflows-playground` holds the same code plus seeded issues and open PRs, for the flows that read GitHub. Details in `testing.md`.
- Who: Adam (2026-12-02).
- Why: per-change tests stay free of network and accounts; the GitHub-reading flows get real, stable data.
- Turned down: the playground only (every test needs network and a login); the local repo only (`pr-review`, `morning-digest` and `verify-ticket` have nothing to read).

## 13. Writes to external systems during tests

- Question: may flows write to the playground?
- Answer: yes, to `adamTrz/agentflows-playground` only: open PRs, comment, push branches. Every other external system stays read only. Shipped flow prompts stay draft only; the write permission covers the seed and reset scripts and any future flow option that posts. Seeding the playground waits for Adam's OK on the seed plan.
- Who: Adam (2026-12-02).

## 14. Agents in the test matrix

- Question: which agents get contract tests and live cells?
- Answer: Claude through `claude-agent-acp` 0.113.0 (installed globally under Node 26) and Copilot through `copilot --acp`. Codex is left out for now (it needs `codex-acp`, which is not installed). Contract tests use the cheapest model: `haiku` for Claude, `auto` for Copilot.
- Who: Adam (2026-12-02).
- Since 2026-12-07: Codex is in the agent config through `codex-acp` 2.13.0 (#115). Its contract tests and live cells are #116.

## Still open or unconfirmed

Resolved by Adam on 2026-12-03 (raised in the review of PR #29):
- No Settings screen in v2. The default `runtimeMode` goes in the user `config.json`; substitutions are a hand-editable file shown on the run page; both `shortcut:`. A Settings screen is roadmap work (decisions 5, 6, 8).
- The agent timeout pauses while a permission question is open (decisions 5, 8).
- The config is per user, not per machine (decision 5).

Other:

- Every default in `docs/v2-agent-agnostic.md` sections 2 to 8 not named above stays unconfirmed (spec status line).
- Not verified live: other ACP agents, Copilot model switching over ACP, plan mode in a real prompt, `claude --resume` on an adapter session, a run over hours, Windows. `kill -9` of the runner mid agent step was verified live on Claude and Copilot on 2026-12-04 (`e2e-log.md`).
- Claude cancel is only partly verified: one of two attempts returned `end_turn` (decision 7 covers the handling, not the cause). On 2026-12-04 the contract test and a live cancel of two parallel turns both stopped within the bound (`e2e-log.md`).
- Not checked: that a concurrency of 3 covers the widest parallel branch in every shipped flow.
- How the settable root is passed is the publish-npm thread's call.
- Steps 2, 3 and 7a are in progress; the other steps in `plan.md` have not started.
