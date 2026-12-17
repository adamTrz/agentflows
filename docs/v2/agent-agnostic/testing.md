# Flows v2 agent agnostic: testing plan

Status: approved by Adam on 2026-12-02 (decisions 12 to 14), updated after the review on PR #29. The playground is seeded with `scripts/seed-playground.ts`; live results are in `e2e-log.md`.

## 1. Layers

| Layer | What it proves | Tokens | Where it runs |
| --- | --- | --- | --- |
| Runner tests | journal, lock, resume, cancel, timeouts, slots, command groups, correction loop, permission policy, late-cancel rule | none | `npm test`, every change |
| Fake ACP agent | the `AcpBackend` JSON-RPC exchange without a real agent: `initialize`, `session/new` with the MCP server, `submit_output`, a bad submit then a correction, `session/cancel`, `session/resume` and `session/load`, `session/request_permission` (approve, ask, unknown) | none | `npm test`, every change |
| Server adapter | the runner adapter behind `run-source.ts` reads a run folder made by the fake ACP agent: engine and agent tags, usage, PRs, transcript, questions, cancel; the Start dialog's substitution question (`test/agent-runs.test.ts`; the adapters as in `test/routes.test.ts` and `test/run-adapters.test.ts`; no browser) | none | `npm test`, every change |
| Contract tests | one real agent behaves like the fake: a session opens in the local fixture, `submit_output` is accepted, usage is recorded, cancel stops a turn, a new process continues the session | yes, small model | opt-in `npm run test:contract`, per agent |
| End to end | a shipped flow runs to an ending on a real agent against the fixture or the playground | yes | manual, from a checklist script, per cell below |
| Browser checklist | each row of spec section 6 shows its without-T3 behaviour on the canvas, one checklist line per row | no (uses a fake-agent run) | manual, steps 8c and 9b and before a release |

The fake ACP agent is a small script under `test/fixtures/` that speaks ACP over stdio and follows a scenario file (like `sims/*.sim.json`, but at the protocol level). The contract tests and the fake share one scenario list, so a fake that drifts from a real agent shows up as a contract failure on the next adapter upgrade. The scenario format covers:
- Session state kept in a file under the test's temp folder, so a new fake process restores a session on `session/resume` or `session/load` after the runner (and the first fake) is killed.
- A log of every prompt the fake receives, so the crash-resume test can assert that only the `submit_output` prompt was sent after the resume.
- A late `end_turn` after `session/cancel` as a variant, because a real Claude cancel did that once in two attempts (SPEC 6 says how the runner handles it).

Contract assertions that real agents can vary on:
- "Cancel stops a turn": the turn ends within 30 seconds of the cancel, the runner records `cancelled` and discards a late result. It does not assert `stopReason: cancelled`.
- "A new process continues the session": prompt 1 sets a codeword, the agent process is stopped, a new process resumes or loads the session and prompt 2 asks for the codeword. A miss on the cheap model is re-run once, then reported as failed.

- "Every shared scenario ends as its expect says": the status and the kind of correction must match; a misfit scenario may take fewer prompts than the fake, since Copilot submits a fitting exit at once (the tool's schema lists the exits) and Claude sometimes fixes a rejected submit in the same turn. `always-rejected` is marked `fakeOnly`: a real agent follows the correction prompt rather than a brief that tells it not to.

- "Approval-required asks": the agent is put in its asking mode, asks before it runs a shell command, and a deny from the question keeps the command from running. The step's outcome after the deny is not asserted.

Running them (`test/contract/`): `npm run test:contract` with Node 26 first on PATH (`nvm use 26`). Each agent's tests skip, with the reason, when its command is not found or Node 26 is not first on PATH. `AGENTFLOWS_CONTRACT_AGENTS=<file>` names an `agents.json` to lay over the defaults, for example to give `copilot` an absolute command when it is installed under another Node. One agent only: `node --test --test-concurrency=1 --test-name-pattern=claude test/contract/*.test.ts`.

"Only Claude" and "only Copilot" are simulated by limiting the agent config to one entry with the `--agents <id>` flag (step 5, #24), not by uninstalling anything.

## 2. Fixture repo: one template, two homes

One template folder in this repo, `test/fixtures/playground/`, is the source of truth. It contains only invented code and text, so it is safe in the public repo.

Contents:
- A small ES module library, no dependencies, `npm test` with `node:test` as the verify command.
- `slugify.js` with today's seeded bug (punctuation and repeated dashes, from `make-sample-repo.sh`), keeping today's passing test.
- `duration.js` with a second seeded bug, for example `parseDuration("1h30m")` returns 60 minutes, with a passing test that misses the case.
- A green baseline: `npm test` passes, so `implement-chain`'s verify catches regressions. Each seeded bug has a repro kept outside `npm test` (for example `repro/*.repro.js`, which `node --test` does not pick up by default) that fails on the baseline.
- `AGENTS.md` with the same three standards as today.
- `.agentflows/project.json` once the per-project plan lands (tickets: GitHub issues, verify: `npm test`); until then the server's per-folder defaults are set once by the setup script.

Two homes:

1. **Local generated repo** (`scripts/make-sample-repo.sh`, extended to copy the template): `git init`, one local "fixture baseline" commit (the review and implement flows diff against a base ref, and a repo with no commit has none; the fixture is never pushed), no remote, under `.sandbox/` (for `npm test`; live runs use a folder outside the checkout, see 2.2). Recreated before each run. Used by `npm test` end to end sim runs, the contract tests, and implement chain live runs. Works offline and with no GitHub account.
2. **GitHub playground** (`adamTrz/agentflows-playground`, private): the same template pushed as `main`, plus issues and open PRs, so flows that read GitHub (`pr-review`, `two-axis-review` with a PR, `verify-ticket`, `morning-digest`, `ticket-to-fix` with an issue) have real data.

Recommendation: both. The local repo keeps every per-change test free of network and accounts; the playground covers the GitHub-reading flows that a local repo cannot.

### 2.1 Seeding the playground (to be run once, after approval)

A script, `scripts/seed-playground.ts <owner/repo>` (step 7b, #37; TypeScript, since it reads `gh` JSON and is tested end to end in `npm test`), idempotent, writes only to `adamTrz/agentflows-playground`, pinned in the script:
- It refuses any `owner/repo` other than the one in `.sandbox/playground.json` (gitignored with `.sandbox/`), exiting non-zero before any `gh` or `git` call. A test covers this.
- `--dry-run` prints one line per item below, in the table's order, and makes no `gh` write or `git push`.
- `--reset` is described after the table.

| Item | Purpose | Used by |
| --- | --- | --- |
| `main`: the template, tag `baseline` | stable code to read | all |
| Issue 1: slugify should strip punctuation and trim dashes (acceptance list from `TICKET.md`) | a clear, small ticket | `ticket-to-fix`, `implement-chain` |
| Issue 2: durations with hours and minutes are parsed wrong (repro steps, no fix hint) | a bug that needs investigation | `investigate-and-decide` |
| Issue 3: support localized slugs (vague feature request) | spec output, no code | `investigate-and-decide` with `format=spec` |
| PR A, branch `seed/fix-duration`: a correct fix for issue 2, with a test, "Fixes #2" | a PR that should pass | `pr-review`, `verify-ticket`, `two-axis-review` |
| PR B, branch `seed/slugify-shortcut`: claims to fix issue 1 but misses repeated dashes, adds a narrating comment and no test | a PR that should be flagged on both axes | `pr-review`, `two-axis-review` |
| Label `agentflows-run` | marks anything a flow creates | reset |

PRs A and B stay open and are never merged, so the data is the same on every run. `morning-digest` sees both open PRs and the open issues.

The shipped flows are draft only, so nothing applies the `agentflows-run` label today and reset's "close labelled items" has nothing to do yet. It is there for the seed script's own items and any future flow option that posts.

Each seed branch gets its own tag (`baseline-fix-duration`, `baseline-slugify-shortcut`) next to `baseline`, so reset has a point to go back to. Seeding stops before any write when a seed ref already holds another commit. Tests use `--remote <local bare repo>` with a stand-in `gh` in `AGENTFLOWS_GH`, no token and an unreachable `GH_HOST`.

Reset: `scripts/seed-playground.ts --reset` moves `main` and the `seed/*` branches back to their tags on the remote (made from the template only when a tag is missing, so the playground stays stable when the template changes) (force push, playground only), closes issues and PRs labelled `agentflows-run`, deletes `flows/*` branches. Running reset is a push, so it is run by Adam or with his OK each time. To roll the playground forward after the template or a seed PR changes, delete the `baseline*` tags on the remote, then run `--reset`.

### 2.2 Pointing flows at it

- Clone it outside this checkout, and pass `make-sample-repo.sh` a folder outside it too for live runs. Why: Claude Code loads instruction files from parent folders, so an agent in a clone under `.sandbox/` reads this repo's `AGENTS.md` ("Issue tracker: adamTrz/agentflows"); two live runs read this repo's issues instead of the playground's that way (`e2e-log.md`, 2026-12-04). That folder is the `project` input; `gh` reads the repo from its remote, as every flow prompt already assumes.
- `ticket` input: `#1` or the issue URL. A bare number is read from the tracker in the `project` folder's `.agentflows/project.json` (`tickets.kind` and `tickets.url`), so an uncommitted file from `agentflows init` also covers steps in a flow worktree. With no project file, the `origin` host decides; any other host makes the step stop instead of guessing (#80). A fresh clone and `make-sample-repo.sh` have no project file; run `agentflows init --yes` in the folder to add one. `pr` input: the PR URL.
- Per-folder defaults (`tickets: github`) for that folder are written by the setup script, later by `agentflows init`.
- Shipped flows stay draft only (they never comment, push or open PRs). Adam's write permission for the playground covers the seed and reset scripts and any future flow option that posts; it does not change the shipped prompts.

### 2.3 The fixture as the "own project" test

The packaging check runs against a fresh copy of the fixture, not this repo:
1. `npm pack` in this repo, install the tarball into a temporary prefix.
2. In a fresh local fixture (or a fresh clone of the playground): `agentflows init --yes`, then `agentflows check`, then a sim run of a built-in flow, then `serve` and `GET /api/settings` shows the fixture as the active project.
3. Nothing is written into the package folder; runs land in the user data folder.

This needs the publish-npm thread's root split and the per-project `findProject`; until then it stays a listed, skipped check.

## 3. Matrix

Engines: T3, runner. Agents: sim, fake ACP, Claude (`claude-agent-acp`), Copilot (`copilot --acp`). Codex (`codex-acp` 2.13.0) since #115; its cells are in section 6. Flows: the 8 in `flows/`.

| Cell | When |
| --- | --- |
| runner x sim x all 8 flows | every change (`npm test`, exists today) |
| runner x fake ACP x `two-axis-review` and `implement-chain`, plus the protocol scenarios | every change (`npm test`) |
| server adapter x a fake-ACP run folder | every change (`npm test`) |
| browser checklist x spec section 6 rows | steps 8c and 9b, and before a release |
| compile output for T3 x all flows: compiles, `runShell` stays the exec version | every change (`npm test`) |
| contract x Claude, contract x Copilot, contract x Codex | on an adapter or CLI upgrade, and before a release |
| runner x fake ACP offering codex-acp's mode values x every runtime mode | every change (`npm test`) |
| runner x Claude only x `implement-chain` on the local fixture | on an adapter or CLI upgrade |
| runner x Copilot only x `implement-chain` on the local fixture | on an adapter or CLI upgrade |
| runner x {Claude only, Copilot only} x the other 6 agent flows (fixture or playground) | before a release, and to finish plan step 10 |
| T3 x as written x `live-smoke`, `implement-chain` | when the walker, the compiler or the T3 version changes |
| runner x sim x the fixture as "own project" (section 2.3) | before a release, once packaging lands |

Done for an end to end cell: the run ends at its expected ending, the run page shows the model that ran and its usage, no commit or push happened outside the playground, and the result is recorded as passed, failed or skipped, never inferred.

How "no commit or push" is checked:
- Before the run, save `git for-each-ref --format='%(refname) %(objectname)'` and `git worktree list` of the fixture and of this repo; after the run, diff. `implement-chain` creates a `flows/*` branch and worktree per run (`flow.worktree`), so a new ref is expected. What must not appear is a new commit: every new ref points at a commit that already existed, and no existing ref moved.
- For the playground, compare `git ls-remote` before and after, and read `gh api repos/<owner>/<repo>/events` for pushes, PRs and comments during the run.

Where results go: `docs/v2/agent-agnostic/e2e-log.md`, committed with the step 10 work or the release PR. One table row per cell per run: date, cell, agent and adapter version, model, run id, result (passed, failed, skipped), note. A failed cell gets its own ticket that blocks #28.

## 4. Environment notes

- Before any live check (contract tests, end to end cells, the browser checklist), run `node src/cli.ts doctor <fixture folder>` from the shell the check runs in. It checks Node 24 or newer (running and first on PATH), the agents' commands on PATH, `web/dist` against `web/src`, that neither the fixture nor the worktrees folder sits under an `AGENTS.md` or `CLAUDE.md` (Claude Code would load it), and that `AZURE_DEVOPS_EXT_PAT` is unset for a GitHub tracker (only a warning when another known project uses Azure Boards, or when the shell's git repo has no `.agentflows/project.json` yet). `npm run serve` runs it too. Fix the FAIL lines that belong to the check: `node`, `agent` and `fixture` for every one; `worktrees` for anything that creates a worktree, that is a flow that sets `worktree: true` or an agent step with `workspace: { type: "worktree" }` (such as `implement-chain` in an end to end cell or the browser checklist), since both make it there (`$AGENTFLOWS_WORKTREES`, default `~/.agentflows/worktrees`); the contract tests' flow does neither today and runs in the fixture; `web build` and `tracker env` for checks that go through `serve`. A `WARN agent <id>` for an agent the check does not use, such as `codex` in the environment below, is expected.
- Flows needs Node 24 or newer (`engines`); this machine's default shell Node is 22.13.1. The contract and end to end scripts run from a checkout, so they check for the development Node, 26 (`.node-version`), and say how to put it first on PATH.
- `claude-agent-acp` 0.113.0 is installed globally under Node 26 and answers `initialize` (protocol 1, `loadSession` and `resume`).
- `copilot` 1.0.118, `claude` 2.1.319, `codex` 0.133.0 and `gh` (account adamTrz, `repo` scope) are on PATH.

## 5. Answers (2026-12-02)

- T1. Both homes: the local generated repo and the playground.
- T2. Seed content as in 2.1. Writes go to the playground only (ADR-0015).
- T3. Template in this public repo; the seed script refuses any repo but the configured one.
- T4. Codex left out for now. Superseded: Codex is in the config since #115, and its cells are in section 6.
- T5. Contract tests on the cheapest model: `haiku` for Claude, `auto` for Copilot (and `gpt-6-luna` for Codex, section 6).

## 6. Codex (#116)

### Cells

The Codex live cells are the contract tests on the real agent, on `gpt-6-luna` ("Fast and affordable model for easier tasks" in the models list of the `codex` 0.172.0 that codex-acp 2.13.0 brings). On 2026-12-09 all 7 passed on `gpt-6-luna`, through codex-acp 2.13.0 run with npx (results on #116 and in `e2e-log.md`). Before that, on 2026-12-08, every cell stopped at `session/new` with "Authentication required", and signing in again fixed it (see Running them). If an account isn't offered `gpt-6-luna`, the run's failure lists the models it offers; change the cell's model in `test/contract/agents.test.ts`.

The tests named "every runtime mode" and "a parallel flow" run for every agent in `CELLS`, Claude and Copilot too; the mode one opens sessions without a prompt, so it spends no tokens.

| Cell | Contract test |
| --- | --- |
| run: a one-step flow through `agentflows start`, `submit_output` accepted, usage and transcript journaled | `codex: a one-agent-step run ...` |
| the shared scenarios (correction loops, reply only), on full-access: written when approval-required Codex asked before `submit_output`, which the runner now allows itself (#273); the cell stays on full-access until a live run shows the scenarios pass on the default | `codex: every other shared scenario ...` |
| cancel within 30 seconds | `codex: cancel stops a turn ...` |
| permission request: approval-required sets `read-only`, Codex asks before a shell command, a deny stops it | `codex: on approval-required ...` |
| resume: a new process continues the session | `codex: a new agent process continues the session ...` |
| every runtime mode sets its Codex mode and Codex confirms it | `codex: every runtime mode sets ...` |
| a parallel flow: two agent steps at once, each in its own session, then a join | `codex: a flow with two agent steps in parallel ...` |

#116 asks that the contract tests pass in `npm run verify`. They do not run there: they spend tokens and need each agent signed in, so they stay opt-in (`npm run test:contract`), like the Claude and Copilot ones. What `verify` does cover for Codex: `npm run typecheck` checks `test/contract/agents.test.ts`, and `npm test` runs the mode mapping without tokens: the fake ACP agent offers codex-acp's four `mode` values, `agent` first as in codex-acp, and every runtime mode must set and confirm the value from `DEFAULT_AGENTS.codex` before the prompt (`test/agents.test.ts`, "codex's default entry, on a fake offering codex-acp's mode values").

### Running them

1. Codex signed in for codex-acp, not only for the `codex` CLI. `codex login status` reads the CLI's login file and can say "Logged in using ChatGPT" while codex-acp answers every `session/new` with "Authentication required" (seen 2026-12-08 on a login file last refreshed 2026-08-29). The check that counts: `node src/cli.ts agents --agents codex` lists Codex's models and modes. It reads `<data folder>/agents.json`, so without a global codex-acp, put the npx entry from step 2 there (or pass `--root` to a folder that has it). If it says "Authentication required", sign in again with `codex logout && codex login`, then check again. That fixed the stale login file seen on 2026-12-08.
2. Run, with Node 26 first on PATH:

   ```sh
   echo '{ "codex": { "command": ["npx", "-y", "@agentclientprotocol/codex-acp@2.13.0"] } }' > /tmp/codex-agents.json
   AGENTFLOWS_CONTRACT_AGENTS=/tmp/codex-agents.json node --test --test-concurrency=1 --test-name-pattern='^codex:' test/contract/*.test.ts
   ```

   With codex-acp installed (`npm install -g @agentclientprotocol/codex-acp@2.13.0`), leave out `AGENTFLOWS_CONTRACT_AGENTS`.
3. Post the results as a comment on #116, and add one row per cell to `e2e-log.md`.

### Skill folders

`DEFAULT_AGENTS.codex.skills` lists `~/.codex/skills`, `.codex/skills` and `.agents/skills`. Read from the strings in the `codex` 0.172.0 binary that codex-acp 2.13.0 brings (no session run): it names `$CODEX_HOME/skills` (default `~/.codex/skills`, labelled `codex-home-skills`) and `.agents/skills` (labelled `user-agent-skills`), and a project `.codex` folder for `config.toml`, `agents` and `hooks`, but no `.codex/skills` string. So `~/.codex/skills` is backed only while `CODEX_HOME` is unset or points at `~/.codex`. The `.agents/skills` string carries a user-level label, so it backs `~/.agents/skills`, which the list does not have, not the project-level `.agents/skills` that it does. Neither project-level entry, `.codex/skills` or `.agents/skills`, is shown either way. To settle it on the live run: put a skill with a codeword in each folder of the fixture and ask the step to name the skills it has.

### The ChatGPT plan usage limit

Not triggered on purpose; read from codex-acp 2.13.0 (`dist/index.js`, `CodexEventHandler`).

- A rate limit that Codex retries itself (`willRetry`) shows as a message and the turn goes on.
- A spent usage limit (`usageLimitExceeded`) ends the turn: codex-acp sends the readable reason as an agent message, which lands in the step's transcript, then answers the prompt with JSON-RPC error -32603 "Internal error". The runner keeps only the error's message, not its `data`, so the step fails with "Internal error". The run pauses, as after any failed step, and can be resumed once the limit resets. It does not hang.
- On a parallel flow, the first branch to fail shows "Internal error"; the walker then interrupts the other branches, and their running steps are recorded as failed with "cancelled" (`Effect.all` in `src/runtime/interpreter.ts`, `onInterrupt` in `src/runner/host.ts`). The run pauses.
- The reason is only in the transcript, not the step's detail. Showing `error.data.message` in the step's failure would need the JSON-RPC peer to keep `data` (`src/runner/jsonrpc.ts`).

