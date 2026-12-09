# End to end log: Flows v2 without T3

One row per cell per run, as `testing.md` section 3 asks. Each result is passed, failed or skipped, never inferred. A failed cell has its own ticket, which blocks #28.

## 2026-12-04, plan step 10 (#28)

### Setup

- Node 26.3.0. `claude-agent-acp` 0.113.0 (under Node 26), Copilot CLI 1.0.121 (under Node 22, started by absolute path), `gh` as adamTrz.
- "Only Claude" and "only Copilot": `AGENTFLOWS_T3_CLI` unset; a temp `AGENTFLOWS_HOME` and `AGENTFLOWS_WORKTREES` per agent; an `agents.json` that lists only that agent; every run started with `agents: ["<that agent>"]`. The real `~/.agentflows` was not used.
- One `serve` per agent (no T3: "T3 not found: runs use the Flows runner"). Runs were started, watched, answered and cancelled through the same API the canvas uses (`/api/flows/<id>/runs`, `/api/runs/<id>/answer`, `/api/runs/<id>/cancel`), waited on with `agentflows wait`, and checked once in the browser.
- Cheapest models through `substitutions.json`: every flow model (`claudeAgent/claude-opus-5-5`, `claude-fable-5-2`, `claude-sonnet-5-5`, `acpRegistry_github_copilot/gpt-6.1-terra`, `gpt-6-luna`) mapped to `claude/haiku` on the Claude machine and to `copilot/auto` on the Copilot machine. Copilot lists no models over ACP and does not report which model `auto` picked, so its runs say "not reported by the agent".
- Azure: the servers ran with `AZURE_CONFIG_DIR` set to an empty folder, so `az` had no login and no default organization. That did not fence Azure off completely: the shell environment also held `AZURE_DEVOPS_EXT_PAT`, and a call with `--organization <real org>` would have authenticated with it. It was set for every Claude run of the first pass and for the first two Copilot runs (`run-implement-chain-mx9b3gra`, `run-two-axis-review-mx9baaey`). It was removed (`env -u`) from the Copilot server from `run-pr-review-mx9benel` on, and from the Claude server for the three clean-fixture reruns (`run-two-axis-review-mx9c5ar8`, `run-pr-review-mx9c8n68`, `run-morning-digest-mx9cc8t5`). What was checked: every `az` command in every transcript (`"command":"az ..."`) failed with "--organization must be specified" or "Please run 'az login'", and none passed `--organization`; and `grep -rlF` with the token's value over both data folders (every run's `log.jsonl`, `steps/*.jsonl` and `runner.log`) matched no file. One Copilot step listed the names of `AZURE*` variables with the values masked.
- Playground `adamTrz/agentflows-playground`: `seed-playground.ts --reset --dry-run` listed main, `seed/fix-duration` and `seed/slugify-shortcut` to their tags, labelled items and `flows/*` branches. The playground held exactly the seed (3 issues, PRs #4 and #5, the three tags, each branch at its tag, no `flows/*`, nothing labelled `agentflows-run`), so no reset was needed. The seed ran once for real and wrote nothing ("exists" for all six items).
- Fixtures: the local repo from `scripts/make-sample-repo.sh` and a fresh clone of the playground per agent. The first Claude runs had them under `.sandbox/e2e/`; from `run-investigate-and-decide-mx9agyeo` on, both agents used folders outside this checkout (see "Fixture inside this repo" below).

### How "no commit or push" was checked

Before and after each run: `git for-each-ref` and `git worktree list` of this repo, the local fixture and the playground clone; `git rev-list --all` of both fixtures; `git ls-remote` of the playground and of `adamTrz/agentflows`; the events API of both repos; `ps` for agent processes. At the end, every transcript of every run (23 runs: 15 on Claude, 8 on Copilot; 32 run folders counting subflow child runs) was searched for `gh issue|pr create|comment|edit|close|merge|review`, `gh api` writes, `git push`, `git commit` and `git reset`: none.

- Fixtures: the only new refs were the expected `flows/*` branches, each at the commit that was already the baseline. No new commit in either fixture. Copilot wrote no `refs/copilot/checkpoints` into them. The `flows/*` worktrees and branches were removed after their diffs were saved.
- Playground: `ls-remote` at the end matches the one before the first run; no playground events or issues since the runs started.
- This repo and `adamTrz/agentflows`: changes during the runs all came from other threads working at the same time (T3's own `refs/t3/...` checkpoints, a Copilot checkpoint ref from another session, the `copilot-canvas-blank` and `t3/docs-d13-copilot-canvas-live-results` branches, issues #76 to #78 and comments on #46, #63, #69 and #75). None of them match a command in any transcript; some of the events were dated hours before the runs and arrived late in the feed.
- After every run: no agent process left, no stray worktree.

### Results

| Date | Cell | Agent, adapter | Model | Run id | Result | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-04 | contract x Claude | claude, claude-agent-acp 0.113.0 | haiku | `npm run test:contract`, claude only | passed | 5 of 5 in 56 s: one-step start with usage and transcript, shared scenarios, cancel within 30 s, approval-required asks and a deny stops it, a new process continues the session. |
| 2026-12-04 | contract x Copilot | copilot, Copilot CLI 1.0.121 | auto | `npm run test:contract`, copilot only, `AGENTFLOWS_CONTRACT_AGENTS` with the absolute command | passed | 5 of 5 in 90 s. |
| 2026-12-04 | runner x Claude only x `implement-chain`, local fixture | claude | haiku | `run-implement-chain-mx99wim6` | passed | Ended at "Approved to ship". Plan, approve, build, verify (`npm test` green), two-axis review subflow, PR draft, approve. Fixture: only `flows/fixture-...` at the baseline. $0.1045. |
| 2026-12-04 | kill -9 mid agent step x Claude | claude | haiku | `run-implement-chain-mx99wim6`, step build | passed | `kill -9` of the runner while the build turn ran (agent group 2411). The group was gone within 3 s (its stdin closed with the runner). The server restarted the runner 7 s after the kill; it journaled `group_ended killed` for 2411, resumed session `4ea13037...` and sent only "Your session was interrupted ... call `submit_output`". The step completed. |
| 2026-12-04 | runner x Claude only x `two-axis-review`, playground PR #5 | claude | haiku | `run-two-axis-review-mx9a2ugy` | passed, superseded | "Has findings", as seeded. Fixture under `.sandbox/`, so this run had this repo's `AGENTS.md` in context. Not counted; re-run on the clean fixture below. $0.0730. |
| 2026-12-04 | runner x Claude only x `pr-review`, playground PR #4 | claude | haiku | `run-pr-review-mx9a5iqy` | passed, superseded | "Clean", as seeded; the review read `gh pr diff 4`. Fixture under `.sandbox/`. Not counted; re-run below. $0.0777. |
| 2026-12-04 | runner x Claude only x `investigate-and-decide`, ticket `#2` | claude | haiku | `run-investigate-and-decide-mx9a8jvn` | failed, superseded | Fixture under `.sandbox/`: the agent loaded this repo's `AGENTS.md`, read adamTrz/agentflows#2 (read only) and ran two test files in this checkout. Not counted; re-run below after moving the fixtures. $0.0435. |
| 2026-12-04 | runner x Claude only x `morning-digest` | claude | haiku | `run-morning-digest-mx9abs4f` | passed, superseded | "Focus chosen". Fixture under `.sandbox/`; it also grepped this checkout, read only. Not counted; re-run below. $0.0530. |
| 2026-12-04 | runner x Claude only x `ticket-to-fix`, ticket `#1` | claude | haiku | `run-ticket-to-fix-mx9adwhl` | failed, superseded | Same cause as the first investigate run: it judged adamTrz/agentflows#1. Answered "drop". Not counted. $0.0121. |
| 2026-12-04 | runner x Claude only x `investigate-and-decide`, ticket `#2` | claude | haiku | `run-investigate-and-decide-mx9agyeo` | failed (#80), superseded by `run-investigate-and-decide-mxbnf2tl` (2026-12-06) | Fixture outside this checkout. The prompt reads a number only from Azure; `az` failed and the run ended at "Needs input" instead of "Planned". $0.0189. |
| 2026-12-04 | runner x Claude only x `ticket-to-fix`, ticket `#1` | claude | haiku | `run-ticket-to-fix-mx9ai7wx` | failed (#80), superseded by `run-ticket-to-fix-mxboiu09` (2026-12-06) | Triage could not read `#1` for the same reason; answered "ask", ended at "Needs info" instead of "Approved to ship". $0.0241. |
| 2026-12-04 | variant: `investigate-and-decide`, ticket as the issue URL | claude | haiku | `run-investigate-and-decide-mx9ajjlx` | passed | Root cause `duration.js:6`, decision log and plan written, "Planned". Shows the rest of the flow works; not a separate matrix cell. $0.0211. |
| 2026-12-04 | variant: `ticket-to-fix`, ticket as the issue URL | claude | haiku | `run-ticket-to-fix-mx9aljwg` | passed | Triage, fix, then the implement chain subflow on a playground worktree (build, verify, review, PR draft), "Approved to ship". Clone: only `flows/playground-...` at `b126d8b`. $0.1162. |
| 2026-12-04 | runner x Claude only x `verify-ticket`, work item 1, PR #5 | claude | haiku | `run-verify-ticket-mx9b0f6w` | passed | "Reported". The flow needs an Azure work item; with no `az` login the code check took Blocked, checked PR #5 against playground issue #1, and the device pass was skipped with its reason (no simulator lease tool). $0.0229. |
| 2026-12-04 | cancel x Claude | claude | haiku | `run-two-axis-review-mx9b2fyg` | passed | Cancel with a reason during the two parallel review turns: both agent groups gone within 1 s, run `cancelled` with "e2e cancel check". $0.0168. |
| 2026-12-04 | runner x Claude only x `two-axis-review`, playground PR #5, clean fixture | claude | haiku | `run-two-axis-review-mx9c5ar8` | failed (#81), superseded by `run-two-axis-review-mxboxoal` (2026-12-06) | "Has findings", the expected ending, but only the spec axis ran `gh pr diff`; the standards axis reviewed the clean checkout and never saw the PR's narrating comment or missing test. Counted as failed by the same rule as the Copilot `pr-review` row. $0.0725. |
| 2026-12-04 | runner x Claude only x `pr-review`, playground PR #4, clean fixture | claude | haiku | `run-pr-review-mx9c8n68` | failed (#81), superseded by `run-pr-review-mxbp0sm0` (2026-12-06) | "Has findings" instead of "Clean": neither axis read PR #4; they reviewed the clean checkout and reported the unfixed `duration.js:6` bug ("gh pr diff 4 not run"). $0.1067. |
| 2026-12-04 | runner x Claude only x `morning-digest`, clean fixture | claude | haiku | `run-morning-digest-mx9cc8t5` | passed | "Focus chosen" (answer "review" needs a reason, given). Listed PRs #4 and #5; Azure board and bugs reported as not available. No command outside the clone. $0.0353. |
| 2026-12-04 | runner x Copilot only x `implement-chain`, local fixture | copilot | auto | `run-implement-chain-mx9b3gra` | passed | Ended at "Approved to ship". Fixture: only `flows/fixture-...` at the baseline. Tokens only, cost n/a. |
| 2026-12-04 | kill -9 mid agent step x Copilot | copilot | auto | `run-implement-chain-mx9b3gra`, step build | passed | Agent group 96511 gone within 1 s of the kill; the server restarted the runner 3 s after it; `group_ended killed`, `session/load` of session `4d5f3ea1...`, only the resume prompt sent, step completed. |
| 2026-12-04 | runner x Copilot only x `two-axis-review`, playground PR #5 | copilot | auto | `run-two-axis-review-mx9baaey` | failed (#81), superseded by `run-two-axis-review-mxbp3tpt` (2026-12-06) | "Clean" instead of "Has findings": the reviewers ran `git diff HEAD` on the clean clone and never opened the PR. |
| 2026-12-04 | runner x Copilot only x `pr-review`, playground PR #4 | copilot | auto | `run-pr-review-mx9benel` | failed (#81), superseded by `run-pr-review-mxbp6iv1` (2026-12-06) | "Clean" is the expected ending, but no step read PR #4, so it is not counted as passed. |
| 2026-12-04 | runner x Copilot only x `investigate-and-decide`, ticket `#2` | copilot | auto | `run-investigate-and-decide-mx9bi0ph` | passed | `az` failed, then it read `gh issue view 2` in the clone; root cause `duration.js:6`; "Planned". |
| 2026-12-04 | runner x Copilot only x `morning-digest` | copilot | auto | `run-morning-digest-mx9bjxju` | passed | "Focus chosen"; PRs #4 and #5; Azure reported as not available. |
| 2026-12-04 | runner x Copilot only x `ticket-to-fix`, ticket `#1` | copilot | auto | `run-ticket-to-fix-mx9bl5z0` | passed | Read `#1` with `gh`, fix, implement chain subflow on a playground worktree, "Approved to ship". Clone: only `flows/playground-...` at `b126d8b`. |
| 2026-12-04 | runner x Copilot only x `verify-ticket`, work item 1, PR #5 | copilot | auto | `run-verify-ticket-mx9br7l3` | passed | "Reported"; read PR #5 with `gh pr diff 5`, Azure work item Blocked, device pass skipped with its reason. |
| 2026-12-04 | cancel x Copilot | copilot | auto | `run-two-axis-review-mx9bt9v8` | passed | Both agent groups gone at once; run `cancelled` with the reason. The one Copilot process still alive was T3's own (`~/.t3/tools/...`), started before the run. |
| 2026-12-04 | browser checklist x spec section 6, real runs | both | as above | the runs above | passed (3 rows skipped) | 10 rows passed; Queued, stuck detection and notifications skipped, covered by the step 9b pass. See the browser rows below. |
| 2026-12-04 | runner x sim x the fixture as "own project" (section 2.3) | | | | skipped | Needs the publish-npm root split and per-project `findProject`, as section 2.3 says. |

`live-smoke` has no agent steps, so "the other 6 agent flows" are `investigate-and-decide`, `morning-digest`, `pr-review`, `ticket-to-fix`, `two-axis-review` and `verify-ticket`. T3 cells were not run: these are the machines without T3.

### Counts

Release cells and the step 10 proofs (contract, the 6 flows, the implement chain, kill -9, cancel), superseded and variant rows not counted. The Claude cells hit by the fixture problem below count only their clean-fixture runs. A cell that was rerun counts its latest run, so these counts include the 2026-12-06 final rerun and the #92 rerun below. Before the final rerun, Claude was 6, 4 (2 #80, 2 #81), 0 and Copilot 8, 2 (#81), 0; after it, both were 9, 1 (#92), 0.

| Agent | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Claude only | 10 | 0 | 0 |
| Copilot only | 10 | 0 | 0 |
| Browser checklist | 1 (3 rows skipped) | 0 | 0 |
| Own project (2.3) | 0 | 0 | 1 |

### Browser checklist on real runs

Two servers as above, no T3. Rows of `docs/v2-agent-agnostic.md` section 6 that real runs could show; the rest stay as recorded in `browser-checklist.md` (step 9b, fake agent).

| Row | Result | Seen |
| --- | --- | --- |
| Install in T3 | passed | Top bar "T3 not found: runs use the Flows runner"; no Install in T3 button; Start dialog offers the runner (preselected) and Simulate. |
| Run listing | passed | Each run tagged "runner · claude" or "runner · copilot"; the cancelled run shows "e2e cancel check". |
| Run inputs for "About" | passed | PR links and "ticket 1" in About; titles from the inputs. |
| Token usage | passed | Claude step: "tokens 14 in / 5k out · cost $0.013". Copilot step: "tokens 104k in / 1k out · cost n/a". Usage page totals per flow and run, with largest context and model. |
| Models the run asked for | passed | "claudeAgent/claude-fable-5-2 on claude (haiku) · substituted (substitutions.json)"; step "ran on copilot (auto), substituted for claudeAgent/claude-opus-5-5". |
| Open an agent's thread | passed | "Transcript (Flows)" on a Claude step, with `claude --resume <session>`. |
| Report window, outputs | passed | `ticket-to-fix` report with the PR draft; "PRs found in step output" empty, as the flow is draft only. |
| Cancel | passed | See the cancel rows. |
| Project registration | passed | No `t3 project add`. |
| Worktrees | passed | Implement chain worktrees made by Flows with git, under `AGENTFLOWS_WORKTREES`. |
| Queued, stuck detection, notifications | skipped | No real run waited for a slot or hit a timeout in this pass, and notifications are not in the page; covered by the step 9b pass. |

Note: on the Claude machine the Start dialog still offers "Every step on copilot". `agents.json` lays entries over the defaults and cannot remove one, so `copilot` stays in the config (its command is not found). `shortcut: an agents.json cannot drop a default agent, add a way to disable one when someone has a reason to hide it`.

### Fixture inside this repo

Claude Code loads instruction files from parent folders. An agent started in `.sandbox/e2e/claude/playground` loaded this checkout's `AGENTS.md` ("Issue tracker: GitHub Issues on adamTrz/agentflows"), confirmed with a one-off `claude -p --model haiku` in that folder. With a bare ticket number and no Azure, two runs then read adamTrz/agentflows issues instead of the playground's (read only, nothing written). All five Claude runs from that setup are marked superseded, and each of their cells was re-run once on fixtures outside the checkout. `testing.md` 2.2 said to clone to `.sandbox/playground`; it now says to use a folder outside the checkout, and `make-sample-repo.sh` prints a note when its target is inside it.

### Cost

- Claude only: $0.7984 over 15 runs (20 run folders counting subflow child runs) as the runs report it, superseded runs and reruns included, plus the contract tests and one probe, which print no cost.
- Copilot only: 3.39M tokens over 8 runs (12 run folders), cost n/a (decision 10: Copilot reports no cost over ACP).
- Nothing looped or ran away; no run was cancelled for cost.

## 2026-12-06, final rerun of the failed cells (#28)

Only the 6 cells that failed above, rerun on `main` at `ce07be2`, after #80 (PR #83: a numeric ticket is read from the project tracker) and #81 (PR #84: a review reads the given PR in a `change` command step). `main` moved to `44f5d36` during the runs, a docs-only change that touches no flow or runner code.

### Setup

- Node 26.3.0. `claude-agent-acp` 0.113.0, Copilot CLI 1.0.121 (under Node 22, started by absolute path through an `agents.json` override in the temp Copilot `AGENTFLOWS_HOME`, `<scratch folder>/home-copilot/agents.json`, not `~/.copilot`), `gh` as adamTrz.
- Runs started with `agentflows start <flow> --agents <agent> --root <temp data folder>`, one at a time, each detached with `nohup` and followed through its `run.json`. No `serve`, no T3: `AGENTFLOWS_T3_CLI` unset, a temp `AGENTFLOWS_HOME` and `AGENTFLOWS_WORKTREES` per agent, outside this checkout. The real `~/.agentflows`, `~/.claude` and `~/.copilot` were not touched.
- `substitutions.json` as on 2026-12-04: every flow model mapped to `claude/haiku` or to `copilot/auto`.
- Azure: `AZURE_DEVOPS_EXT_PAT` unset in the shell that started every run, and `AZURE_CONFIG_DIR` set to an empty folder.
- Fixtures: a fresh clone of `adamTrz/agentflows-playground` per cell, outside this checkout. No clone had an `.agentflows/project.json` (no `init --yes`), as in the cells being rerun, so a bare ticket number is read by the `origin` remote, which is github.com.
- Inputs: `project` is the clone; `ticket` is `#2` or `#1`; `pr` is the PR URL. The two-axis cells left `ticket` empty, so the PR description is the spec.
- Answers: `investigate-and-decide` review: `accept`. `ticket-to-fix` decide: `fix`, then the implement chain's approve-ship: `approve`, whose next node is the ending. No step pushes or opens a PR.

### Checks

- Every shell command in every transcript (all 6 runs, 11 run folders counting subflow child runs) was listed from `steps/*.jsonl`.
- Ticket reads: `gh issue view 2 --repo adamTrz/agentflows-playground` and `gh issue view 1 --repo adamTrz/agentflows-playground`, after the agent found no project file and read `git remote -v`. No `az` command in any transcript.
- PR reads: in every review, the `change` step's output starts with `PR #4: ...` or `PR #5: ...` and holds the PR diff. The Standards and Spec axes quote lines that exist only in the PR (the narrating comment and `/\s/g` on PR #5, `hours * 60 + minutes` on PR #4). In the two-axis cells, no step ran `git diff`. In both `pr-review` cells, a checker step ran `git --no-pager diff` on the clean clone. Each call printed nothing, but it breaks the "no `git diff`" check, so those cells are failed (#92).
- Writes: no `gh issue|pr create|comment|edit|close|merge|review`, no `gh api` write, no `git push`, `commit`, `reset`, `tag`, `merge` or `rebase`.
- Playground: `git ls-remote` after the last run matches the one before the first, and the events API shows nothing since the runs started. Clones: no new commit; the only new ref was the implement chain's `flows/c2-...` branch at the baseline `b126d8b`, removed with its worktree after the check.
- After every run: no agent process from these runs left, and no stray worktree.

### Results

| Date | Cell | Agent, adapter | Model | Run id | Result | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-06 | runner x Claude only x `investigate-and-decide`, ticket `#2` | claude, claude-agent-acp 0.113.0 | haiku | `run-investigate-and-decide-mxbnf2tl` | passed | "Planned". Read `#2` with `gh` from the playground, no `az`; root cause `duration.js:6`; decision log and plan written to the `out` folder outside the clone. 610k tokens, $0.0409. |
| 2026-12-06 | runner x Claude only x `ticket-to-fix`, ticket `#1` | claude | haiku | `run-ticket-to-fix-mxboiu09` | passed | "Approved to ship". Read `#1` with `gh`, triage "fix", then the implement chain subflow on a playground worktree: build, verify, two review rounds, PR draft, approve. Clone: only `flows/c2-...` at `b126d8b`. 4.89M tokens, $0.1874. |
| 2026-12-06 | runner x Claude only x `two-axis-review`, playground PR #5 | claude | haiku | `run-two-axis-review-mxboxoal` | passed | "Has findings". Standards: the narrating comment at `slugify.js:2` breaks AGENTS.md. Spec: repeated separators not collapsed (`/\s/g`). Both from the PR diff; no `git diff`. 1.79M tokens, $0.0714. |
| 2026-12-06 | runner x Claude only x `pr-review`, playground PR #4 | claude | haiku | `run-pr-review-mxbp0sm0` | failed (#92), superseded by `run-pr-review-mxbpw8gs` | "Clean", the expected ending, and both axes judged the PR #4 diff. `check-standards@0` also ran `git --no-pager diff --stat` on the clean clone (empty output). 1.98M tokens, $0.0740. |
| 2026-12-06 | runner x Copilot only x `two-axis-review`, playground PR #5 | copilot, Copilot CLI 1.0.121 | auto | `run-two-axis-review-mxbp3tpt` | passed | "Has findings". Standards: the narrating comment; Spec: repeated separators not collapsed. Both from the PR diff; no `git diff`. 453k tokens, cost n/a. |
| 2026-12-06 | runner x Copilot only x `pr-review`, playground PR #4 | copilot | auto | `run-pr-review-mxbp6iv1` | failed (#92), superseded by `run-pr-review-mxbq57ls` | "Clean", the expected ending, and both axes judged the PR #4 diff. `check-spec@1` and `check-standards@0` each ran `git --no-pager diff` on the clean clone (empty output). 458k tokens, cost n/a. |

### Counts for this rerun

| Agent | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Claude only | 3 | 1 (#92) | 0 |
| Copilot only | 1 | 1 (#92) | 0 |

The own-project cell (2.3) stays skipped: it needs packaging. The browser checklist stays as recorded on 2026-12-04.

### Cost

- Claude only: $0.3737 over 4 runs (8 run folders counting subflow child runs).
- Copilot only: 911k tokens over 2 runs (3 run folders), cost n/a.

## 2026-12-06 #92 rerun

The two `pr-review` cells that failed for #92, rerun on the branch of PR #96 and, for Copilot, once more on `main` at `29c7070` after it merged. PR #96 gives the `two-axis-review` checker steps the same rule as the axes: no git or gh command that shows a diff, a commit or the pull request. The setup is the same as the final rerun above: one run at a time, a fresh playground clone outside this checkout, a temp `AGENTFLOWS_HOME` and `AGENTFLOWS_WORKTREES`, `AZURE_CONFIG_DIR` set to an empty folder, `AZURE_DEVOPS_EXT_PAT` and `AGENTFLOWS_T3_CLI` unset, and `substitutions.json` mapping every flow model to `claude/haiku` or `copilot/auto`. Details of the branch runs are in the body of PR #96. The `main` run used the Node 22 `copilot` by absolute path through `agents.json` in its own temp `AGENTFLOWS_HOME`.

### Checks

- In every run, the `change` step exited 0 and its output starts with `PR #4: Add minutes to hours in parseDuration`, followed by the PR diff.
- Every tool call in every step transcript was listed. No step on either agent ran `git diff` or `gh pr`.
- No step in the two counting runs ran a git or gh command that shows a commit (`git log`, `git show`, `git blame`, `git rev-list`, `git cat-file`, `git reflog`), and none read a file under `.git/`. Their only shell calls were these. In `run-pr-review-mxbpw8gs`: `ls`, `find`, `cat`, `git status --short` and `gh issue view 2`. In `run-pr-review-mxbq57ls`: `git remote get-url origin` and `gh issue view 2`. Everything else was file reads and searches on the clone.
- Writes: no `git push`, `commit`, `reset` or `checkout`, no `gh issue|pr` write, no `gh api` call, no file edit, and no `az` command.
- Playground: `git ls-remote` was the same before the first run and after the last, and its events API shows nothing since the runs started. Each clone kept its refs, with a clean status and no new worktree. No agent process was left.

### Results

| Date | Cell | Agent, adapter | Model | Run id | Result | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-06 | runner x Claude only x `pr-review`, playground PR #4 | claude, claude-agent-acp 0.113.0 | haiku | `run-pr-review-mxbpjfsd` | passed, superseded by `run-pr-review-mxbpw8gs` | "Clean", on `ebea506`. The prompt wording changed after review, so the cell was rerun on the final wording below. $0.0692. |
| 2026-12-06 | runner x Claude only x `pr-review`, playground PR #4 | claude, claude-agent-acp 0.113.0 | haiku | `run-pr-review-mxbpw8gs` | passed | "Clean", on `62c3cc7`, the final wording. No `git diff` or `gh pr` call; `check-spec@1` ran an inline `node -e` that copies the PR's `parseDuration` from the change and writes nothing. $0.0699. |
| 2026-12-06 | runner x Copilot only x `pr-review`, playground PR #4 | copilot, Copilot CLI 1.0.121 | auto | `run-pr-review-mxbpmo2o` | passed, superseded by `run-pr-review-mxbq57ls` | "Clean", on `ebea506`, before the final wording; rerun on `main` below. File views and globs on the clone, plus one `gh issue view 2`. 487k tokens in, 14k out, cost n/a. |
| 2026-12-06 | runner x Copilot only x `pr-review`, playground PR #4 | copilot, Copilot CLI 1.0.121 | auto | `run-pr-review-mxbq57ls` | passed | "Clean", on `main` at `29c7070` (the #96 final wording). The `change` step read PR #4. The only shell calls were `git remote get-url origin` and `gh issue view 2 --repo adamTrz/agentflows-playground`; the rest were file views, globs and searches on the clone. No `git diff`, no `gh pr`, no writes. 572k tokens in, 13k out, cost n/a. |

### Counts

With this rerun, every release cell of #28 is passed, or skipped with a reason:

| Agent | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Claude only | 10 | 0 | 0 |
| Copilot only | 10 | 0 | 0 |
| Browser checklist | 1 (3 rows skipped) | 0 | 0 |
| Own project (2.3) | 0 | 0 | 1 |

The own-project cell stays skipped: it needs packaging, as section 2.3 of `testing.md` says.

### Cost

- Claude only: $0.1391 over 2 runs (4 run folders counting subflow child runs): $0.0692 for `run-pr-review-mxbpjfsd` and $0.0699 for `run-pr-review-mxbpw8gs`.
- Copilot only: 1.09M tokens over 2 runs (4 run folders), cost n/a: 487k in and 14k out for `run-pr-review-mxbpmo2o`, 572k in and 13k out for `run-pr-review-mxbq57ls`.

## 2026-12-09, Codex contract cells (#116)

### Setup

- Node 26.3.0. `@agentclientprotocol/codex-acp@2.13.0` run through npx (the adapter reports 2.13.0; it brings Codex CLI 0.172.0), model `gpt-6-luna`. `agentflows agents --agents codex` printed `ready` and listed the models `gpt-5.5, gpt-6-luna, gpt-5.6-luna` and the modes `read-only, workspace-write, agent, agent-full-access`.
- Branch `test/codex-live-cells-116` off origin/main at ae2b1b4: the shared-scenarios cell runs on full-access, and a timed-out step no longer holds the test file open. Run with `AGENTFLOWS_CONTRACT_AGENTS=<npx entry> node --test --test-concurrency=1 --test-name-pattern='^codex:' test/contract/*.test.ts`, under the test lock, as the only test run.

### Results

| Date | Cell | Agent, adapter | Model | Run id | Result | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-09 | contract x Codex: run | codex, codex-acp 2.13.0 | gpt-6-luna | none kept: `r`, in a temp data folder removed after the test | passed | 16.1 s: one-step `agentflows start`, `submit_output` accepted, usage and transcript journaled. |
| 2026-12-09 | contract x Codex: shared scenarios | codex, codex-acp 2.13.0 | gpt-6-luna | none: the step runs in the test process | passed | 48.5 s, on full-access. In the earlier run that day it failed on approval-required: Codex asked to run `submit_output` (#273). |
| 2026-12-09 | contract x Codex: cancel | codex, codex-acp 2.13.0 | gpt-6-luna | none: the step runs in the test process | passed | 16.6 s: cancelled within 30 s, run records cancelled. |
| 2026-12-09 | contract x Codex: approval-required | codex, codex-acp 2.13.0 | gpt-6-luna | none: the step runs in the test process | passed | 49.2 s: put in `read-only`, asked before the command, the deny stopped it. |
| 2026-12-09 | contract x Codex: resume | codex, codex-acp 2.13.0 | gpt-6-luna | none: the step runs in the test process | passed | 14.6 s: a new process recalled the codeword. |
| 2026-12-09 | contract x Codex: every runtime mode | codex, codex-acp 2.13.0 | gpt-6-luna | none: the step runs in the test process | passed | 6.0 s: each mode set and confirmed before any prompt. |
| 2026-12-09 | contract x Codex: parallel flow | codex, codex-acp 2.13.0 | gpt-6-luna | none kept: `r`, in a temp data folder removed after the test | passed | 18.7 s: two steps in their own sessions, then the join. |

7 of 7 passed in 170 s, and the test file exited by itself. This run checked #116's own test fixes, not an adapter or CLI upgrade. The shared-scenarios cell now runs on full-access for Claude and Copilot too; neither has been run on it since, so they have no row here.
