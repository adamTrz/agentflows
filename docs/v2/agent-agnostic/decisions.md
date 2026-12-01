# Flows v2 agent agnostic: decision log

Source spec: `docs/v2-agent-agnostic.md`. Spike: `research/v2-spike/`.

Who decided, in short:
- "Claude for Adam": my recommendation, accepted by Claude on Adam's behalf. Unconfirmed until Adam confirms it himself.
- "Adam": my recommendation, accepted by Adam (the turn came with no answer text, which the flow treats as accepting).

Nothing here is approval to implement.

## 1. Where the runner runs

- Question: does the Flows runner run inside the Flows server process (as sim runs do today, `src/server/server.ts:413`), or as its own process?
- Answer: a separate detached process per run. It owns `.runs/<runId>/lock`. The server only watches `.runs`.
- Who: Claude for Adam (unconfirmed).
- Why: a server restart then kills neither the run nor its agent processes, so "a run survives a restart of the Flows server" holds without a resume. The canvas already reads run state from `.runs`.
- Turned down: in-process runner (every server restart becomes a crash resume that may redo a half-finished agent turn); one long-lived runner daemon for all runs (one crash stops every run, and it needs its own lifecycle).

## 2. Cancel and timeouts for command steps

- Question: command steps run inside the walker through `exec` with a fixed 30-minute timeout (`src/runtime/interpreter.ts:11-17`, import in the header at `src/compiler/compile.ts:61`). How does the runner cancel them and apply the node timeout?
- Answer: a header seam. The generated header defines `runShell`. T3 output keeps the current exec version. Runner output gets a version that starts the command in its own process group, kills the group on cancel and applies the node timeout. The walker is otherwise unchanged.
- Who: Claude for Adam (unconfirmed).
- Why: one function, one walker (D-v2-2 holds), and D-v2-3 items 5 and 6 become true for command nodes.
- Turned down: keep `exec` and document that command steps cannot be cancelled and always time out at 30 minutes; move commands into a new host primitive (T3 has no such primitive, so the T3 output would diverge).

## 3. Engine when T3 is present (spec 9.2)

- Question: with T3 configured, which engine runs a flow?
- Answer: T3 by default when the T3 CLI is configured (`AGENTFLOWS_T3_CLI`, `src/cli.ts:75`); the runner otherwise. The Start dialog has a per-run engine switch. Each run is tagged with its engine.
- Who: Claude for Adam (unconfirmed).
- Why: the existing T3 setup keeps working, including answers from T3's Workflows page and phone. The switch lets the runner be tried on real work.
- Turned down: always the runner (drops T3 features); always T3 when present (the runner stays untested on Adam's machine).

## 4. Shipping claude-agent-acp (spec 9.1)

- Question: bundle `@agentclientprotocol/claude-agent-acp` as a agentflows dependency, or have users install it?
- Answer: configure, not bundle. `agents.json` defaults to `claude-agent-acp` on PATH. The README names the tested version 0.113.0 and the install command. Readiness says when it is missing, with that command.
- Who: Claude for Adam (unconfirmed).
- Why: bundling is a dependency change and pulls in the Claude Agent SDK. The adapter churns (renamed once in November, 0.113.0 published three days before the check), so bundling means a agentflows release per adapter fix. Copilot needs nothing extra (`copilot --acp` is built in).
- Turned down: bundle a pinned version.

## 5. Permission policy (spec 9.5, extended)

- Question: (a) what does a node with no `runtimeMode` mean in the runner (T3 uses the user's T3 default, `research/t3code/apps/server/src/workflows/WorkflowAgentThreads.ts:217`)? (b) For `approval-required`, does a permission request become a canvas question or is it refused?
- Answer: (a) a per-machine default in Settings, starting at `full-access` and shown plainly. A flow that wants less sets `runtimeMode` on the node. (b) Approval-required requests become canvas questions (approve or deny, with the request text) plus a notification. Unknown request kinds are refused.
- Who: Claude for Adam (unconfirmed). (a) changed my recommendation; (b) is my recommendation.
- Why: none of the 8 files in `flows/` sets `runtimeMode`; they run on Adam's T3 default (`full-access`) today, and every agent step runs shell (tests, gh, az, git). A stricter default would turn each step into a string of approval questions. A refusal on approval-required would stall the agent with no way to recover.
- Turned down: (a) `auto-accept-edits` as the default (my recommendation); guessing approval-required from exit names like review or verify (fragile). (b) refuse every approval-required request.

## 6. Remembering model substitutions (spec 9.4)

- Question: when a flow names a provider or model this machine lacks, where is the Start dialog's answer remembered?
- Answer: per machine, in a gitignored file next to `agents.json`, keyed by flow-file provider and model (for example `acpRegistry_github_copilot/gpt-6.1-terra` to `claude/opus`) and applied across all flows. Settings lists and clears the mappings. Each run records the model that actually ran.
- Who: Claude for Adam (unconfirmed).
- Why: flow files stay portable; one person's "I only have Claude" does not overwrite another's; one answer covers every flow.
- Turned down: write the mapping into the flow file; key it per flow.

## 7. A result that lands after cancel

- Question: a turn can end normally after `session/cancel` (`research/v2-spike/claude-acp.log:17`: `end_turn` 4.5 s after cancel). What happens to that result?
- Answer: on a user cancel of the run, discard it and mark the step cancelled. On a step timeout, an accepted `submit_output` that arrives before the session stops completes the step. The transcript keeps the late result either way.
- Who: Claude for Adam (unconfirmed).
- Why: a cancelled run must stay cancelled. A timeout exists to unstick a run, so a valid result that arrives as the timer fires is what the person wanted.
- Turned down: always discard; always journal the result as completed.

## 8. Agent timeout and concurrency (spec 9.3)

- Question: default timeout for an agent step without one, and how many agent steps run at once?
- Answer: 45 minutes and 3 agent steps across all runs, both editable in Settings. The clock starts when the step's session opens, not while it is queued. Correction prompts count against the same clock (as T3 does, `workflowAgent.ts:370`).
- Who: Claude for Adam (unconfirmed).
- Why: the slowest live agent step took 25 minutes under heavy load (`SPEC.md` section 11). Three covers the shipped fan-out of two reviews plus a claim check.
- Turned down: no default timeout (keep the 30-minute "looks stuck" heuristic, `server.ts:235`); unlimited concurrency.

## 9. Skill readiness note (spec 9.7)

- Question: warn when a prompt names a skill the step's agent does not have?
- Answer: yes, a non-blocking readiness warning computed from each agent's known skill folders (spec section 3). It fires only when a prompt names a skill that exists for some agent on this machine but not for the step's resolved agent.
- Who: Claude for Adam (unconfirmed).
- Why: cheap, and it catches the real `pr-body` case. Matching only names that exist somewhere avoids false warnings on ordinary words.
- Known consequence, accepted: the uncommitted change in `flows/implement-chain.flow.json` moves the PR draft step to Copilot (`gpt-6.1-terra`) with a fallback to `~/.claude/skills/pr-body/SKILL.md`, so the warning fires on it today even though the step copes.
- Turned down: no check; a blocking error; detecting skills through an agent session.

## 10. Cost display

- Question: Claude reports USD over ACP; Copilot reports tokens but no cost over ACP. What do the canvas and Usage show?
- Answer: tokens for every agent. Cost only where the agent reports it over ACP: USD for Claude, "n/a" for Copilot. Never add USD and premium requests together.
- Who: Adam.
- Why: there is no verified way to get Copilot's premium requests over ACP; a guessed cost is worse than none.
- Turned down: premium requests from the Copilot CLI usage file (not produced on the ACP path); an estimated cost.

## 11. Where flows live (spec 9.6, SPEC 10.5)

- Question: this repo's `flows/`, a per-project folder, or `~/.flows/`?
- Answer: unchanged for v2: `flows/` under the Flows root. The root becomes settable at startup, so a user without this repo can point Flows at any folder. `.runs/`, `agents.json` and the substitution file live under that root.
- Who: Adam.
- Why: no other decision depends on it. A per-project or home layout is a separate product choice with its own migration.
- Checked: the root is hard-coded today (`src/cli.ts:11`, used at `:28`, `:56`, `:58`), so a settable root is new work.
- Turned down: per-project folder and `~/.flows/` for v2.

## Still open or unconfirmed

- Decisions 1 to 9 are unconfirmed: Claude accepted them on Adam's behalf. Adam needs to confirm or change each.
- Every default in `docs/v2-agent-agnostic.md` sections 2 to 8 not named above stays unconfirmed (spec status line).
- Not verified live: other ACP agents, Copilot model switching over ACP, plan mode in a real prompt, `claude --resume` on an adapter session, a run over hours, `kill -9` of the runner mid-step, Windows.
- Claude cancel is only partly verified: one of two attempts returned `end_turn` (decision 7 covers the handling, not the cause).
- Not checked: that a concurrency of 3 covers the widest parallel branch in every shipped flow.
- How the settable root is passed (flag, environment variable, or both) is not decided.
- Implementation is not approved.
