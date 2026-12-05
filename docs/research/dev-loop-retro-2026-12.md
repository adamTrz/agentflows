# Dev-loop retro, 2026-12-03 to 2026-12-05

Status: proposals only, for Adam to approve. Nothing in docs/agents, the skills, CI or the memory rules was changed.

Scope: PRs #60 to #83 in adamTrz/agentflows (13 PRs: #60, #62, #64–#70, #75, #79, #82, #83; the other numbers in the range are issues), the issues they close or filed as fallout (#61, #63, #71–#74, #76–#78, #80, #81), the 11 `Agent review` workflow runs from 2026-12-03 to 2026-12-05, and `docs/v2/agent-agnostic/e2e-log.md`. The data was pulled with `gh` on 2026-12-05, about 21:10 UTC. No tests were run.

One limit applies to every number below: every commit, review comment, reply, label change and merge that a person or a local agent made shows up as `adamTrz`, because they all use Adam's `gh` login. Only `claude[bot]` (Apex) and `github-actions[bot]` (the workflow) can be told apart. So "who merged" can't be answered from GitHub. Proposal 6 is about this.

## Metrics

Rounds are Apex rounds that posted a summary marker, plus local review passes. A local pass is one burst of inline comments, or a review body, posted as `adamTrz`. Findings are inline review threads. Declined means the thread was answered without the asked change: left as is, deferred, kept, or "not fixable". Hours run from opening the PR to merging it.

| PR | Type | Reviewer and rounds | Findings | Fixed / declined | Hours to merge | Fix commits re-reviewed before merge |
|---|---|---|---|---|---|---|
| #60 canvas extension | code, +1156 | Apex 1 (incomplete, 0 findings) + local 1 | 12 | 11 / 1 | 0.30 | no (+152 lines) |
| #62 incomplete-review fix | CI, +43 | local 1 (can't be Apex-reviewed) | 4 | 4 / 0 | 20.2 | no (+9) |
| #64 agent detection | code, +432 | local 1 | 8 | 8 / 0 | 0.20 | no (+182) |
| #65 workspaces | code, +687 | local 1 | 11 | 11 / 0 | 0.44 | no (+392) |
| #66 runner canvas | code, +541 | local 1 | 14 | 12 / 2 | 0.56 | no (+194, including a `feat` commit made after the review) |
| #67 model substitution | code, +588 | local 1 | 11 | 10 / 1 (left open for Adam) | 0.27 | no (+164) |
| #68 canvas on real agents | code, +162 | Apex 1 + a failed round 2 that posted 3 comments + a local re-check | 12 | 11 / 1 | 5.77 | **yes** |
| #69 Start dialog question | code, +692 | local 1 | 12 | 12 / 0 | 0.62 | no (+162) |
| #70 30-minute review | CI, +5 | local 1 (review body, no threads) | 0 (1 nit in the body) | 0 / 1 | 0.03 | none needed |
| #75 process rules | docs, +32 | Apex 1, round 2 running | 10 | 9 / 1 | open, 27.3 h from the review to the first reply | — |
| #79 D13 live results | docs, +6/−5 | Apex 3 (the cap) | 7 (3 + 2 + 2) | 7 / 0 | 0.44 | no (2 commits after round 3) |
| #82 live proof log | docs, +110 | local 1 | 5 | 5 / 0 | 0.27 | no (+17) |
| #83 ticket tracker | flows, +53 | local 1 | 8 | 7 / 1 | 1.16 | no (+43) |

Totals: 114 threads, 8 declined (7%). By severity tag, from the first line of each finding: 1 blocker, 2 must-fix, 3 hard violations, 33 should-fix, 14 judgement calls and 49 nits. The rest carry only an axis tag. 113 of 114 threads were resolved when their PR merged or as of now. The one that wasn't is #67's design question for Adam.

Workflow runs: 9 in the window (plus #58's on 2026-12-03, just before it). Apex round times were 1.8 min (#60, incomplete), 15.4 and 20.3 min (#68, the second failed at the old 20-minute limit), 6.6 min (#75), and 3.9, 6.0 and 9.4 min (#79). #58's run failed at 30.4 min. The median completed round took 6.6 min.

Label outcome: none of the 12 merged PRs ever had `agent-ready-to-merge`. 8 of 12 never asked for the CI review (`agent-needs-review` was never set on #62, #64–#67, #69, #70, #82 and #83). For #62 and #70 that was by design, since they edit `agent-review.yml`. For #64–#67 Apex was broken (#61, until #62 merged at 11:38 on 2026-12-04). #69, #82 and #83 came after that fix and still skipped it.

## Known incidents, checked

1. **#79, a one-paragraph docs change, took 4 review rounds.** Partly true. It hit the cap of 3 Apex rounds, not 4, in 22 minutes, with 4 fix commits plus 1 more after round 3. Round 1 earned its keep: it caught the false "Confirmed" status line (incident 3) and a Q2 claim resting on a check row that [asserts the opposite](https://github.com/adamTrz/agentflows/pull/79#issuecomment-7420435113). Rounds 2 and 3 raised 4 findings, all judgement calls or "missing (partial)" about where provenance sits. One was a regression the round-2 fix had caused: "[re-raise: the round-2 dedup fix walked back the staleness marker](https://github.com/adamTrz/agentflows/pull/79#discussion_r4804321870)". The PR ended in `ready-for-human` and merged 4 minutes after round 3, and the label is still on the merged PR. That's 7 findings on 11 changed lines. The local reviews of code PRs ran at about 1 finding per 50 added lines.
2. **#75 sat 27 h with 10 unanswered findings.** Confirmed. Round 1 landed at 17:46 on 2026-12-04, and the first reply and fix (`1e74e44`) came at 21:04 on 2026-12-05, 27.3 h later. **#62** sat the same way: its last commit was at 15:25 on 2026-12-03 and its local review at 10:39 the next day, a 19.2 h wait for a review nobody had been asked to run. A third stall the brief didn't list: **#68** went to `ready-for-human` at 12:25 after the failed round 2, its fixes were pushed at 12:33, and the [independent re-check](https://github.com/adamTrz/agentflows/pull/68#pullrequestreview-6193615176) and merge came at 17:31, 5 h later. That's about 51 h idle across three PRs. In each case the step the PR waited on (author replies, a local review, a re-check after `ready-for-human`) belonged to nobody who was still running.
3. **"Confirmed live by Adam" in a DECISIONS status line.** Confirmed. `6cd358e` replaced D13's `- Unconfirmed.` with "Confirmed live by Adam on 2026-12-04: all ten checks … passed". Apex round 1 flagged it as a [Standards hard violation](https://github.com/adamTrz/agentflows/pull/79#discussion_r4804078831) ("this line claims a confirmation the evidence doesn't provide"), and `a4a0a88` restored `- Unconfirmed.`. In round 2 Apex added that DECISIONS.md "has no status wording that distinguishes 'Adam ran the live check' from 'decision not signed off'". So the gap is in the format, not just this one slip.
4. **The #60 round finished before its sub-agents; #58 and #68 timed out.** Confirmed. The [#60 round-1 summary](https://github.com/adamTrz/agentflows/pull/60#issuecomment-7381705495) says the sub-agents "were still running when output was requested" and still set `agent-reviewed`. The author removed it 2 minutes later and filed #61, and #62 fixed it the next day. The #68 round 2 run (`47331045037`) failed at 20.3 min against the 20-minute step limit, *after* posting 3 inline comments. #58's run (`47126755475`) failed at 30.4 min. #70 raised the limits to 30 and 40 minutes and merged 2 minutes after it opened. No timeouts since then, but the only rounds since were on docs PRs (max 9.4 min).
5. **Environment mistakes.**
   - Wrong PATH on the serve restart: not in the GitHub record, so it's unverified here. It fits `e2e-log.md:9`, which puts `claude-agent-acp` under Node 26 and the Copilot CLI under Node 22 ("started by absolute path"): the machine has two Node installs, and only one of them has the ACP adapter.
   - Stale `web/dist`: confirmed by #77 ("the canvas and the plain browser page … were blank, with `Uncaught TypeError: n.map is not a function`", during the #46 live check). Still open.
   - Fixtures under `.sandbox/` loading this repo's AGENTS.md: confirmed. `e2e-log.md:34-38` marks 5 runs superseded. The agent "loaded this repo's `AGENTS.md`, read adamTrz/agentflows#2" and judged #1 instead of the playground ticket. The same thing happened to a Claude run started on its own for a check (`e2e-log.md:95`).
6. **Local-only failure in `test/agents.test.ts`, "a missing claude-agent-acp …".** Unverified, since running it was out of scope. A plausible cause is in the test itself: it empties `PATH` only for `claude` (`test/agents.test.ts:657`). Its `start` assertion already allows an optional "or map it in substitutions.json" clause (line 672), whose presence depends on which *other* agents run on the host. So the result depends on the host's PATH, just like the serve incident. A cheap check: run that one test under Node 26 and under Node 22 with the default PATH and compare.

## Patterns

### P1. The written merge gate and the real one have split

`docs/agents/workflow.md` says step 6 is "Done when the PR has `agent-ready-to-merge`. Adam merges", and that the orchestrator should "Never merge". The memory rule `merge-after-cross-review` lets the orchestrator merge once "a different agent … ran code review … and the authoring agent then fixed or answered every comment". All 12 merges followed the memory rule, and none had `agent-ready-to-merge`. #75 (issue #71) exists to close this gap and has been open 27 h. Its round-1 findings show what went wrong: "[the merge re-check is circular](https://github.com/adamTrz/agentflows/pull/75#discussion_r4803547033)", and the label is "self-asserted".

Neither version of the rule asks for the fix commits to be reviewed. 10 of 12 merged PRs merged fix commits that nobody reviewed after the review, about 1,300 added lines in all (the column above). On #66 that included a new `feat(web)` commit (`48b1866`) made 4 minutes before the merge. Only #68 had a re-check of its fix commits, and it took the 5 h stall to get one. #67 merged with a thread still open that was marked "[nit, design question for Adam (not decided here)](https://github.com/adamTrz/agentflows/pull/67#discussion_r4799183223)". The memory rule says to "Ask first if … a decision is still open".

### P2. Nobody owns a PR after its author thread ends

workflow.md step 2 already says to watch the PR with `until: "merged"`. That didn't stop #75 (27 h), #62 (19 h) or #68 (5 h). The step only works while the author thread is alive. The incomplete-run and failure paths also hand off to "Over to Adam" or `ready-for-human`, which in practice meant "wait until someone notices".

### P3. The code-review skill reviews prose as if it were code, and later rounds re-review everything

On docs PRs, Apex applies Fowler smells to prose: "Duplicated Code", "Mysterious Name", "Shotgun Surgery" (#75 and #79). #75 got 10 findings on 32 added lines and #79 got 7 on 11 changed lines. Round 1 was valuable both times: the false confirmation (#79), and the [claim rule that contradicted issue-tracker.md](https://github.com/adamTrz/agentflows/pull/75#discussion_r4803546508) (#75). Rounds 2 and 3 of #79 were only about wording and where the provenance sits. The round prompt does say "`git log <that sha>..HEAD` shows what changed since". But it still runs the full skill against `origin/main`, so each round can raise new judgement calls on unchanged text, and fixes of nits cause new nits (#79, round 3).

### P4. PR bodies and status lines claim more than the evidence shows

This was the most common finding outside test gaps, and both kinds of reviewer raised it:
- #60, the only blocker: `Closes #46` while an acceptance criterion was still unmet ([link](https://github.com/adamTrz/agentflows/pull/60#discussion_r4786388057)).
- #65: "[The PR body says a crash in the middle of a continued step … are not tested](https://github.com/adamTrz/agentflows/pull/65#discussion_r4799057195)", and "Older run folders without it still resume" was not true.
- #66: checklist rows skipped with no reason, "[this skip is not justified, and it hides a real gap](https://github.com/adamTrz/agentflows/pull/66#discussion_r4799050832)".
- #67: "[the PR says the `modelThatRan` shortcut … is resolved, but nothing asserts it](https://github.com/adamTrz/agentflows/pull/67#discussion_r4799181911)".
- #68: "Tests cover the new routes" overstated what the tests check ([link](https://github.com/adamTrz/agentflows/pull/68#discussion_r4799500755)).
- #79: "Confirmed live by Adam" (incident 3), and "all ten checks passed" counted an inverted row.
- #82: the run counts didn't match the table, and "passed" hid 3 skipped rows.

### P5. The pre-PR `/code-review` misses about 10 findings a PR

Every code PR has an "address code review" commit before it opened (`bc55f54`, `a73dc7c`, `ca8bd57`, `2d1c311`, `344abf4`, `c72a661`). The second review still found 8 to 14 each. About half the 114 findings mention a missing or weak test (57 contain "test"), and 20 are about a stand-in or fake drifting from the real thing, mostly `test/fake-agentflows.ts` on #68. So step 3 runs. Its coverage is the weak part, mainly on test gaps and on behaviour only the real server shows.

### P6. Parallel PRs leave stale cross-references

#64–#67 merged within 35 minutes (11:07 to 11:42) and #68–#69 soon after. Each needed a "Merge origin/main" commit, and the next reviews found references made stale by a sibling PR's merge:
- #68: "[no Cancel button … until #40](https://github.com/adamTrz/agentflows/pull/68#discussion_r4799500929)", but #40 had closed with #66.
- #69: "[still says … once #38 lands](https://github.com/adamTrz/agentflows/pull/69#discussion_r4799517082)".
- #66 waiting on #65.

### P7. Two severity vocabularies, and no rule that nits don't block

The local reviewers tag findings `blocker / must-fix / should-fix / nit`. Apex tags them `Standards · hard violation / judgement call` and `Spec · wrong / missing / partial`. Nothing says which ones block a merge or justify another round. So the author fixes everything (106 of 114) and asks for another round, which is how #79 used all 3.

### P8. The environment isn't checked before it's used

Three of the six incidents are about the environment: the Node version and PATH, a stale `web/dist`, and a fixture that picked up a parent folder's AGENTS.md. Each was found only after a live run had failed or gone blank, and each cost re-runs: 5 superseded e2e runs, and the #46 live check blanking twice (#77, #78).

## Proposals, ranked

Each proposal names the target, the change, the evidence, the signal to watch and the effort.

### 1. One merge gate, written in one place, that re-checks the fix commits (M)

- **Target:** `docs/agents/workflow.md` (Orchestrator section and step 6), the memory rule `merge-after-cross-review.md`, and #75, which is already in review and can carry it.
- **Change:** Replace both rules with one, in workflow.md, which the memory rule then only points to. The orchestrator may merge a non-release PR when:
  1. a reviewer other than the author reviewed it, by Apex round or a local `/code-review`;
  2. every thread has a reply and is resolved, and none is waiting on Adam;
  3. the commits after the last reviewed SHA have been re-checked. That means an Apex round with no new commits after it, or a local `/code-review <last reviewed sha>` whose result is posted as a PR review;
  4. the head SHA it merges is the one that was re-checked.

  Drop "Adam merges" and "Never merge" for non-release PRs, and keep the release-please exception first. Say so in the PR comment the orchestrator posts when it merges.
- **Evidence:** 0 of 12 merges had `agent-ready-to-merge`. 10 of 12 merged fix commits nobody had reviewed (about 1,300 lines, including the `feat` commit `48b1866` on #66). #67 merged with an open question for Adam. #75's findings call the current check "circular" and "self-asserted".
- **Signal:** Merged PRs whose head SHA was never reviewed (target 0), and PRs merged with unresolved threads (target 0).

### 2. The orchestrator owns every open PR until it merges, with a sweep (S)

- **Target:** orchestrator memory (a new rule, `pr-ownership`, linked from `thread-ownership`) and workflow.md's Author agent step 2.
- **Change:** When an agent opens a PR, the *orchestrator* calls `watch_pull_request` on it with `until: "merged"`, as well as the author. The orchestrator also runs a `schedule_task` sweep every 2 h while any agent PR is open. The sweep lists open PRs with the labels `agent-changes-requested`, `ready-for-human`, or none, plus PRs that edit `agent-review.yml` with no review yet. Any PR idle for more than 1 h goes back to its author thread, or to a fresh author thread if that one has ended. `ready-for-human` from a *failed* run, as opposed to the round cap, is something the orchestrator handles itself: it re-requests once, or runs the local re-check, and pings Adam only after that.
- **Evidence:** #75 waited 27.3 h, #62 19.2 h and #68 5 h (about 51 h in all). The watch step in workflow.md already existed and didn't prevent any of them.
- **Signal:** The longest time a PR waits on an agent (target under 2 h), and the hours a PR spends in `agent-changes-requested` or `ready-for-human`.

### 3. Docs mode and incremental rounds in the Apex prompt (M)

- **Target:** the prompt in `.github/workflows/agent-review.yml`, plus a docs-review rules file it reads (for example `docs/agents/review-rules.md`). This PR edits `agent-review.yml`, so it needs a local review.
- **Change:**
  - When the diff touches only `*.md`, post inline only Spec · wrong or missing findings and Standards hard violations: false claims, contradicted rules, wrong status. Judgement calls on wording go to the summary only, and none of them leads to `agent-changes-requested` alone.
  - From round 2 on, review only `<last_sha>..HEAD` and the existing threads. Don't run the full review against `origin/main` again, and don't raise new judgement calls on unchanged lines.
  - If the round has only summary-only judgement calls left, set `agent-reviewed`.
- **Evidence:** #79 used 3 rounds and 22 min for 11 changed lines. Rounds 2 and 3 raised only provenance or wording points, one of them a regression caused by a fix. #75 got 10 findings on 32 lines. Both docs PRs had real, important findings in round 1, and this keeps those.
- **Signal:** Rounds per docs PR (target 1–2), and the share of round-2+ findings that are judgement calls.

### 4. Claims must cite their evidence, and agents never write "Confirmed" (S)

- **Target:** workflow.md step 4 (an addition after `/pr`). The DECISIONS.md legend (line 3). The delegate brief template in the orchestrator's memory (a new feedback rule next to `merge-after-cross-review`).
- **Change:**
  - In the PR body, each Evidence claim names the test or command output that backs it. A checklist row marked `skipped` says why. Use `Closes #n` only when every acceptance box is met, otherwise `Refs #n` with what's left.
  - In DECISIONS.md, status lines are `- Unconfirmed.` or `- Confirmed by Adam on <date> (<link to his words>).` Evidence from a live check goes in `Sources:` as "Checked live by Adam on <date>", never in the status line.
  - Briefs say: "Only Adam's own words approve a decision. Running a check isn't approval. Never write Confirmed."
- **Evidence:** P4's eight findings (#60's blocker, #65, #66, #67, #68, #79 twice, #82). Apex's #79 round-2 note on the missing status vocabulary.
- **Signal:** Findings whose text says the PR body, checklist or status claims something the code or tests don't back (about 8 in this batch, target near 0).

### 5. An environment preflight before serve, live checks and fixtures (M)

- **Target:**
  - a new `scripts/doctor.sh` (or `node src/cli.ts doctor`), run by `npm run serve`;
  - `scripts/copilot-canvas-check.sh` and the other wizard scripts;
  - `scripts/make-sample-repo.sh`;
  - AGENTS.md (one line);
  - issue #77, which already covers the `web/dist` part.
- **Change:**
  - The doctor fails loudly when `node -v` is below 26 (the `engines` field), or when `claude-agent-acp` or `copilot` isn't on the PATH serve will use. It prints `command -v` for each, so a restart with the wrong PATH shows at once.
  - It warns when `web/dist` is older than `web/src` (#77).
  - It refuses a fixture path that has an AGENTS.md or CLAUDE.md in any parent folder.
  - The wizard scripts call the doctor first.
  - AGENTS.md: "Restart serve with `npm run serve` from a login shell; check `node -v` is 26."
- **Evidence:** incident 5 (all three parts), `e2e-log.md:9` (two Node installs), 5 superseded e2e runs, and the canvas blanking twice during #46.
- **Signal:** Live runs or checks marked superseded or blank because of the environment (6 in this batch).

### 6. Sign every agent action with its thread (S)

- **Target:** workflow.md (the reply format and the local-review format), and the orchestrator's merge comment.
- **Change:** Every review body, inline reply and merge comment an agent posts with Adam's login ends with `— <role> agent, T3 thread <name>`. The orchestrator posts `Merged by the orchestrator under workflow.md#merging, reviewed SHA <sha>` before it merges. Longer term, a separate bot login for agents would do this (L, and that's Adam's call).
- **Evidence:** All 114 replies, the 9 local reviews and all 12 merges show up as `adamTrz`. This retro couldn't tell whether Adam or an agent merged #79 while it still had `ready-for-human`.
- **Signal:** Actions in the PR history whose actor can't be told (100% now, target 0).

### 7. One severity scale, with "nits don't block" (S)

- **Target:** a short severity table in workflow.md's Agent review section, which both `/code-review` runs (local and in CI) are told to use. The Apex prompt maps its kinds onto it.
- **Change:**
  - **blocker** (hard violation, Spec wrong): fix before merge.
  - **should-fix**: fix, or decline with a reason.
  - **nit** (judgement call): may be declined with a one-line reason, and never needs another round by itself.
- **Evidence:** P7. 106 of 114 findings were fixed, including 49 nits. #79's last two rounds were all judgement calls.
- **Signal:** Rounds started only to clear nits, and the time from the first review to the merge.

### 8. Refresh before asking for a review (S)

- **Target:** workflow.md Author agent step 1.
- **Change:** Before asking for or re-asking for a review: merge `origin/main`, then `git log --merges` for the PRs merged since the branch point, and grep the diff for `#<n>` of every issue they closed. Fix any "until #n" or "once #n lands" that is now stale.
- **Evidence:** P6 (#68 and #69, after #64–#67 merged within 35 minutes).
- **Signal:** Stale cross-reference findings (3 in this batch).

### 9. Make the pre-PR `/code-review` look for test gaps and stand-in drift (S)

- **Target:** the `/implement` brief in the orchestrator's delegate template, or workflow.md step 3.
- **Change:** Step 3 must list, for each claim in the PR body, the test that pins it. For each stand-in (`test/fake-*.ts`), it names the real behaviour the stand-in skips. Gaps go in the PR body, not the reviewer's lap.
- **Evidence:** P5. About 10 findings per code PR after a pre-PR review, half about tests, and 20 about stand-in drift.
- **Signal:** Findings per code PR in the first external round (about 11 now).

### 10. Keep tests independent of the host's PATH (S, after a check)

- **Target:** `test/agents.test.ts` (the "a missing claude-agent-acp…" test and its neighbours).
- **Change:** First confirm the cause (incident 6). If it holds, write an `agents.json` that sets `PATH` for *every* configured agent in that test, so the optional substitutions clause is always there or never there, and drop the `?`.
- **Evidence:** Incident 6. The test only passes on some machines. Not verified here.
- **Signal:** Local-only test failures.

## What went well

- The incomplete-run fix (#62) worked: no round was miscounted after it.
- Apex's round 1 caught the two things that mattered most in the window: the false confirmation on #79, and the circular merge check on #75.
- Authors answered on the thread itself, every time. All 114 threads have a reply, and 113 are resolved.
- The #28 live log recorded its fixture contamination honestly and re-ran the affected cells, instead of counting them.
