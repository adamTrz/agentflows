# Flows v2 agent agnostic: testing plan

Status: approved by Adam on 2026-12-02 (decisions 12 to 14). Nothing seeded or pushed yet; seeding the playground waits for Adam's OK on section 2.1.

## 1. Layers

| Layer | What it proves | Tokens | Where it runs |
| --- | --- | --- | --- |
| Runner tests | journal, lock, resume, cancel, timeouts, slots, command groups, correction loop, permission policy, late-cancel rule | none | `npm test`, every change |
| Fake ACP agent | the `AcpBackend` JSON-RPC exchange without a real agent: `initialize`, `session/new` with the MCP server, `submit_output`, a bad submit then a correction, `session/cancel`, `session/resume` and `session/load`, `session/request_permission` (approve, ask, unknown) | none | `npm test`, every change |
| Contract tests | one real agent behaves like the fake: a session opens in the local fixture, `submit_output` is accepted, usage is recorded, cancel stops a turn, a new process continues the session | yes, small model | opt-in `npm run test:contract`, per agent |
| End to end | a shipped flow runs to an ending on a real agent against the fixture or the playground | yes | manual, from a checklist script, per cell below |

The fake ACP agent is a small script under `test/fixtures/` that speaks ACP over stdio and follows a scenario file (like `sims/*.sim.json`, but at the protocol level). The contract tests and the fake share one scenario list, so a fake that drifts from a real agent shows up as a contract failure on the next adapter upgrade.

"Only Claude" and "only Copilot" are simulated by limiting the agent config to one entry (a `--agents claude` flag or a test agent config), not by uninstalling anything.

## 2. Fixture repo: one template, two homes

One template folder in this repo, `test/fixtures/playground/`, is the source of truth. It contains only invented code and text, so it is safe in the public repo.

Contents:
- A small ES module library, no dependencies, `npm test` with `node:test` as the verify command.
- `slugify.js` with today's seeded bug (punctuation and repeated dashes, from `make-sample-repo.sh`).
- `duration.js` with a second seeded bug, for example `parseDuration("1h30m")` returns 60 minutes, with a passing test that misses the case.
- `AGENTS.md` with the same three standards as today.
- `.agentflows/project.json` once the per-project plan lands (tickets: GitHub issues, verify: `npm test`); until then the server's per-folder defaults are set once by the setup script.

Two homes:

1. **Local generated repo** (`scripts/make-sample-repo.sh`, extended to copy the template): `git init`, one baseline commit, no remote, under `.sandbox/`. Recreated before each run. Used by `npm test` end to end sim runs, the contract tests, and implement chain live runs. Works offline and with no GitHub account.
2. **GitHub playground** (`adamTrz/agentflows-playground`, private): the same template pushed as `main`, plus issues and open PRs, so flows that read GitHub (`pr-review`, `two-axis-review` with a PR, `verify-ticket`, `morning-digest`, `ticket-to-fix` with an issue) have real data.

Recommendation: both. The local repo keeps every per-change test free of network and accounts; the playground covers the GitHub-reading flows that a local repo cannot.

### 2.1 Seeding the playground (to be run once, after approval)

A script, `scripts/seed-playground.sh <owner/repo>`, idempotent, writes only to the repo it is given and refuses any other name than the one in a local, gitignored config:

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

Reset: `scripts/seed-playground.sh --reset` moves `main` and the `seed/*` branches back to their tags (force push, playground only), closes issues and PRs labelled `agentflows-run`, deletes `flows/*` branches. Running reset is a push, so it is run by Adam or with his OK each time.

### 2.2 Pointing flows at it

- Clone once to `.sandbox/playground` (gitignored). That folder is the `project` input; `gh` reads the repo from its remote, as every flow prompt already assumes.
- `ticket` input: `#1` or the issue URL. `pr` input: the PR URL.
- Per-folder defaults (`tickets: github`) for that folder are written by the setup script, later by `agentflows init`.
- Shipped flows stay draft only (they never comment, push or open PRs). Adam's write permission for the playground covers the seed and reset scripts and any future flow option that posts; it does not change the shipped prompts.

### 2.3 The fixture as the "own project" test

The packaging check runs against a fresh copy of the fixture, not this repo:
1. `npm pack` in this repo, install the tarball into a temporary prefix.
2. In a fresh local fixture (or a fresh clone of the playground): `agentflows init --yes`, then `agentflows check`, then a sim run of a built-in flow, then `serve` and `GET /api/settings` shows the fixture as the active project.
3. Nothing is written into the package folder; runs land in the user data folder.

This needs the publish-npm thread's root split and the per-project `findProject`; until then it stays a listed, skipped check.

## 3. Matrix

Engines: T3, runner. Agents: sim, fake ACP, Claude (`claude-agent-acp`), Copilot (`copilot --acp`). Codex is left out for now (decision 14). Flows: the 8 in `flows/`.

| Cell | When |
| --- | --- |
| runner x sim x all 8 flows | every change (`npm test`, exists today) |
| runner x fake ACP x `two-axis-review` and `implement-chain`, plus the protocol scenarios | every change (`npm test`) |
| compile output for T3 x all flows: compiles, `runShell` stays the exec version | every change (`npm test`) |
| contract x Claude, contract x Copilot | on an adapter or CLI upgrade, and before a release |
| runner x Claude only x `implement-chain` on the local fixture | on an adapter or CLI upgrade |
| runner x Copilot only x `implement-chain` on the local fixture | on an adapter or CLI upgrade |
| runner x {Claude only, Copilot only} x the other 6 agent flows (fixture or playground) | before a release, and to finish plan step 10 |
| T3 x as written x `live-smoke`, `implement-chain` | when the walker, the compiler or the T3 version changes |
| runner x sim x the fixture as "own project" (section 2.3) | before a release, once packaging lands |

Done for an end to end cell: the run ends at its expected ending, the run page shows the model that ran and its usage, no commit or push happened outside the playground, and the result is recorded as passed, failed or skipped in a run log, never inferred.

## 4. Environment notes

- Node 26 is needed (`engines`); this machine's default shell Node is 22.13.1. Contract and end to end scripts check for Node 26 and say how to put it first on PATH.
- `claude-agent-acp` 0.113.0 is installed globally under Node 26 and answers `initialize` (protocol 1, `loadSession` and `resume`).
- `copilot` 1.0.118, `claude` 2.1.319, `codex` 0.133.0 and `gh` (account adamTrz, `repo` scope) are on PATH.

## 5. Answers (2026-12-02)

- T1. Both homes: the local generated repo and the playground.
- T2. Seed content as in 2.1. Writes go to the playground only (decision 13).
- T3. Template in this public repo; the seed script refuses any repo but the configured one.
- T4. Codex left out for now.
- T5. Contract tests on the cheapest model: `haiku` for Claude, `auto` for Copilot.
