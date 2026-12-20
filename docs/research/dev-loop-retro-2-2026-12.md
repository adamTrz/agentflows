# Dev-loop retro 2, 2026-12-06 to 2026-12-18

Status: proposals only, for the maintainer to approve. Nothing in docs/agents, the scripts, CI or the memory rules was changed.

Scope: every PR merged after #84, from #93 (2026-12-06) to #550 (2026-12-18). That is 223 merged PRs: 13 release-please PRs, which the maintainer merges and which are left out of the gate numbers, and 210 agent PRs. The data was pulled with `gh` (one GraphQL query per PR, the check runs on each merged head, and every `CI` run on `main`) on 2026-12-20. No tests were run. Retro 1 is `docs/research/dev-loop-retro-2026-12.md` on branch `retro-dev-loop-1`; its numbers cover 12 PRs, #60 to #83.

The limit from retro 1 still holds: every human and local-agent action shows up as `adamTrz`. Who merged a PR is inferred: a `Merged …` comment means the orchestrator merged it, and a one-way-door PR with no such comment was merged by the maintainer.

The window has three periods, by merge time:

| Period | Merged | Agent PRs | The review rule that applied |
|---|---|---|---|
| A | before 2026-12-13 | 146 | CI review rounds (`agent-review.yml`, up to 3), with a [local review](../agents/merging.md#local-review) standing in when the rounds ran out, failed, or the PR edited `agent-review.yml`. The merge gate (#85, from #111 on 2026-12-07) asked for a reviewed head. Apex Sentinel joined as a fifth gate condition from #295 (2026-12-09). |
| B | 2026-12-13 to 2026-12-16 | 46 | Apex option B: no more CI rounds. A local review by another agent, plus Sentinel. |
| C | 2026-12-17 on | 18 | As B, and the final review comes from a delegate that is neither the author nor the merger (decided 2026-12-17, recorded on #515). From 2026-12-18 a "ready for you" handoff names both the reviewed head and the current head, and main must be green before a merge. |

## Numbers

A review covers a SHA when it is a CI round marker (`<!-- agent-review round=N sha=… -->`) naming it, a local review whose first line names that full SHA, or an approving Apex Sentinel run on it.

| Metric | Retro 1 (12 PRs) | Retro 2 (210 PRs) | Target |
|---|---|---|---|
| 1. Merged head no review covered | 10 of 12 | **4 of 210** (#186, #187, #202, #256; all period A) | 0 |
| 1a. Same, with the strict format rule (first line names the full SHA) | — | 46 of 210, all period A; 42 of them were reviewed but named a short SHA or used another prefix | 0 |
| 1b. Merged head with no review other than Sentinel (what gate conditions 1 and 4 ask for) | — | 18 of 210 (A 5, B 11, C 2) | 0 |
| 2. Merged with unresolved review threads | 1 (#67) | 3 (#93, #98, #458), plus 1 round that posted 3 threads after the merge (#423) | 0 |
| 3. CI (verify, and verify-node24 from #450) passed on the merged head | 12 of 12 | 209 of 210 (#458 had only skipped runs) | all |
| 4. Longest wait on an agent | 27.3 h (#75) | 18.1 h overnight (#462); 5.7 h in a working day (#539) | under 2 h |
| 4a. PRs with an agent wait over 2 h | 3 | 42 (20 in the day, 22 overnight) | 0 |
| 4b. Longest wait on the maintainer | — | 45.2 h (#281, parked on purpose), 25.1 h (#356, one-way door) | — |
| 5. Status or merge lines that claimed more than the evidence | about 8 findings | 13 merge comments with the wrong provenance, 1 PR body claim left unanswered (#423) | 0 |
| 6a. Since 2026-12-17: chief-merged PRs whose final review came from a separate delegate | — | 5 of 7 after #515 was filed (#516 and #522 were not) | all |
| 6b. Handoffs since 2026-12-18 naming the reviewed and the current head | — | 1 of 1 (#549) | all |
| 6c. Merges onto a red main | — | 6 (#137, #459, #462, #539, #543, #545), plus 2 while a failing main run was still running (#249, #502) | 0 |
| 6d. Main reds caused by a PR's own diff | — | 0 of 6; all 6 were timing-dependent tests | 0 |

The re-review rule (#85) held: once Sentinel ran on every PR, no merged head went unreviewed. The weak spots moved: how a local review is recorded, how long a ready PR waits, and whether main is green.

## 1. Reviewed heads, by period

**Period A (CI rounds).** 4 heads had no review of any kind:

- [#186](https://github.com/adamTrz/agentflows/pull/186): round 3 reviewed `5e034ec` at 15:35. Fix commit `0667ace` came at 15:37:04, and the PR merged at 15:37:55, 9 s after the author thread said the fix commit still needed a local review. It touches `.github/workflows/pages.yml`, a one-way door.
- [#187](https://github.com/adamTrz/agentflows/pull/187): round 3 reviewed `9e5a206`, then the branch was rebased and force-pushed (5 new commits, head `9ad35db`). It merged 54 min later with no review of the new head. Also a workflow-file door.
- [#202](https://github.com/adamTrz/agentflows/pull/202) and [#256](https://github.com/adamTrz/agentflows/pull/256): the last review covered the PR's own commits, and two later commits only merged `main` in. The author's comments say `npm run verify` passed on each merge. Both were one-way doors held for the maintainer. A merge commit can still change behaviour, so this is a gap in the rule, not a slip.

42 more heads were reviewed but don't meet the strict rule: the review's first line names a 7-character SHA (`Local review of 751a5fa`, #105, and 30 more), or the review was a comment with another heading (`## Local re-review of 77c9594..afc5b84`, #102; `## Final check (d32d3c2)`, #119; `Re-review of …` reviews on #93, #96, #97, #98, #110). `scripts/agent-review.sh reviewed` reads the review's `commit_id`, so the gate counted most of these, but a reader of the PR can't match them to a head without opening each one.

**Period B (Apex option B, local reviews).** Every head had an approving Sentinel run. 11 heads had no local review of that head: [#422](https://github.com/adamTrz/agentflows/pull/422), [#424](https://github.com/adamTrz/agentflows/pull/424), [#435](https://github.com/adamTrz/agentflows/pull/435), [#436](https://github.com/adamTrz/agentflows/pull/436), [#444](https://github.com/adamTrz/agentflows/pull/444), [#447](https://github.com/adamTrz/agentflows/pull/447), [#449](https://github.com/adamTrz/agentflows/pull/449), [#450](https://github.com/adamTrz/agentflows/pull/450), [#451](https://github.com/adamTrz/agentflows/pull/451), [#452](https://github.com/adamTrz/agentflows/pull/452), [#456](https://github.com/adamTrz/agentflows/pull/456). In most, the local review covered an earlier head and a fix round followed; in #456 there was no local review at all. Three more (#433, #434, #446) had a review whose body was lost or posted as an issue comment. #515 already lists these. None after #456 (2026-12-15).

Local reviews in period B posted no inline comments: 0 local-review threads across 46 PRs, against 14 in period C's 18 PRs. merging.md says each finding is an inline comment, so it becomes a thread. When the findings sit only in the review body, condition 2 ("every thread resolved") passes without them.

**Period C (reviewer is not the merger).** Every head had Sentinel. 2 heads had no local review of the head, and the maintainer merged both:

- [#539](https://github.com/adamTrz/agentflows/pull/539): the last local review covered `3a25df9`. Three more commits followed (`1e765d1`, `298ae27`, `91604cf`, the last a code change at 20:10), and the PR merged the next morning at `91604cf`.
- [#545](https://github.com/adamTrz/agentflows/pull/545): the last local review covered `a96edbe`. The branch was rebased to `b986736` and merged the next morning.

These two led to the 2026-12-18 rule that a handoff names both heads.

## 2. Unresolved threads at merge

- [#93](https://github.com/adamTrz/agentflows/pull/93) (3 threads) and [#98](https://github.com/adamTrz/agentflows/pull/98) (4): every thread was answered "Fixed in …" and re-reviewed, but none was resolved. Both merged on 2026-12-06, before the #85 gate.
- [#458](https://github.com/adamTrz/agentflows/pull/458): Sentinel opened a new Minor thread at 08:57:44 ("AGENTS.md still points the pre-ticket read at workflow.md"). The PR merged 46 s later, at 08:58:30, with the thread unanswered.
- [#423](https://github.com/adamTrz/agentflows/pull/423): a CI round was requested after Apex option B started. The PR merged at 13:54, and the round finished at 14:02 with 3 threads, one of them a Standards hard violation: the Merge Danger line said `src/cli.ts` changed only help text. Nobody answered them.

The `main` ruleset has required conversation resolution since 2026-12-18, so GitHub now refuses the #458 case.

## 3. CI on the merged head

209 of 210 heads had a passing `verify` (and `verify-node24`, once #450 added it). The exception is [#458](https://github.com/adamTrz/agentflows/pull/458): its only CI run on `cb4d5c5` came from the `edited` event, so `verify` and `verify-node24` were skipped. `merge-gate.sh ci` would refuse that ("at least one run must have passed"), but #458 is a one-way door, and the maintainer's merges don't run the gate script. Main went red on the next push (`430f39d`), from a flaky test.

Four commits on `main` never got a finished CI run, because a later push cancelled theirs: `038c1d5` (#306), `4fdbd39` (#436), `816699a` (#452), `59b03b2` (#471).

## 4. Idle time

A gap is the time between two events on a PR (a commit, comment, review, thread reply, label, force-push or Sentinel result) before it merged. It counts as a wait on the maintainer when a hold comment (a one-way-door hold, or a note that the maintainer parked the PR) came before it with no push since, or when it is the last gap before the maintainer merged a one-way door.

**Waits on agents:**

- In working hours, the longest was 5.7 h. On 2026-12-17, [#539](https://github.com/adamTrz/agentflows/pull/539), [#541](https://github.com/adamTrz/agentflows/pull/541) and [#544](https://github.com/adamTrz/agentflows/pull/544) got their first reviews at about 13:36. The authors' fix rounds landed at about 18:43.
- On 2026-12-15, a batch of 9 PRs (#454, #455, #457–#463) sat 4.3 h from about 10:15. Sentinel had failed on several of them (`apex-sentinel:failed`). orchestrator.md says to re-request once, but the local reviews only came at about 14:30.
- Overnight, the longest was 18.1 h: [#462](https://github.com/adamTrz/agentflows/pull/462) had Sentinel's pass at 14:38 and got its local review and merge the next morning. The same happened to 21 other PRs, mostly ready PRs whose review delegate or merge waited for the next morning's session.

The idle sweep that #86 added was disabled during the window (#515, point 3), so nothing worked on PRs between sessions.

**Waits on the maintainer:**

- [#281](https://github.com/adamTrz/agentflows/pull/281), 45.2 h: parked on purpose by the maintainer on 2026-12-09, then merged after the maintainer said to merge it.
- One-way doors held to the next day: [#356](https://github.com/adamTrz/agentflows/pull/356) (25.1 h), [#313](https://github.com/adamTrz/agentflows/pull/313) (19.0 h), [#317](https://github.com/adamTrz/agentflows/pull/317) and [#424](https://github.com/adamTrz/agentflows/pull/424) (18.4 h each), and 14 more over 2 h.

Overnight holds on doors are expected. They only matter when a door PR collects pushes while it waits.

## 5. Claims beyond the evidence (#87)

- Merge comments that named the wrong reviewer: 11 PRs merged on 2026-12-08 and 09 say "reviewed at that SHA (by the CI agent review)" when no CI round covered the head and a local review did: [#188](https://github.com/adamTrz/agentflows/pull/188), #209, #213, #228, #243, #250, #252, #254, #258, [#272](https://github.com/adamTrz/agentflows/pull/272), #287. The snippet's `<reviewer>` placeholder was filled with a fixed phrase. The heads were reviewed, but the record names the wrong reviewer.
- [#475](https://github.com/adamTrz/agentflows/pull/475) and [#476](https://github.com/adamTrz/agentflows/pull/476): "Merged f52229e…: reviewed at that SHA". That SHA is the squash commit on `main`, which nobody reviewed. The review covered the PR head (`2d4c5e5`, `1205a6b`).
- [#423](https://github.com/adamTrz/agentflows/pull/423): the Merge Danger line was wrong about `src/cli.ts`, as above, and it was never corrected.
- In the right direction: from #400 on, merge comments say when the local review covered an earlier head and the commits after it only merged `main` (#400, #422, #436). From 2026-12-17 they name the reviewed head and the main commit separately ("Merged e334a3d: reviewed at c4252c6"). Sentinel and local reviews still catch body claims before merge: #541's "the review gets the plan the Plan step writes" and #452's ADR status were both fixed. The open #552 body says the maintainer "confirmed" a decision, which its review flagged.

## 6. New since retro 1

**Reviewer is not the merger (from 2026-12-17).** #515, which records the decision, was filed at 11:55. After that time, the chief of staff merged 7 PRs:

- [#516](https://github.com/adamTrz/agentflows/pull/516) and [#522](https://github.com/adamTrz/agentflows/pull/522) merged with "reviewed at … (by chief-of-staff local review)": the merger was also the final reviewer.
- From #541 (19:08) on, all 5 (#541, #542, #544, #546, #550) say "by an independent review delegate, not the merger", and each review's first line says the same.

Those signatures don't name the delegate's thread, so GitHub alone can't prove the independence. #508, #509, #510 and #514 merged the same morning with chief-signed reviews, before #515 was filed. The maintainer merged #505, #521, #523, #539, #543, #545 and #549. For those, the chief's own sub-agent may review.

**Handoffs naming both heads (from 2026-12-18).** One handoff since then: #549 ("4808f800 is both the head the sub-agent reviewed and the current head"). The rule came out of #539 and #545 on 2026-12-17 (section 1).

**Main green at each merge.**

| Merged PR | Main state at the merge |
|---|---|
| [#137](https://github.com/adamTrz/agentflows/pull/137) | red since `ba02a0a` (#143, flaky resume test) |
| [#459](https://github.com/adamTrz/agentflows/pull/459), [#462](https://github.com/adamTrz/agentflows/pull/462) | red since `430f39d` (#458, flaky token test), 3 min earlier |
| [#543](https://github.com/adamTrz/agentflows/pull/543) | red since `20e32b2` (#546), 6 min earlier |
| [#539](https://github.com/adamTrz/agentflows/pull/539), [#545](https://github.com/adamTrz/agentflows/pull/545) | red since `a297259` (#543), the next morning |
| #249, #502 | a run that later failed was still running |

**Did the main breakages come from an axis a review skipped?** Main's CI failed 6 times in the window. Each time it was a timing-dependent test, and a re-run passed:

| Main commit | Failing test | Test added in |
|---|---|---|
| `ba02a0a` (#143) | a runner killed mid agent step continues the session | crash-resume work (before the window) |
| `f37b33d` (#235) | two extension processes starting serve at once | #60 |
| `430f39d` (#458) | every call carries the token serve wrote | #194 |
| `3b233a2` (#470) | a step waiting on a permission question … does not time out | ACP permissions work (before the window) |
| `20e32b2` (#546), `a297259` (#543) | a permission question carries the tool call's details (#548) | [#491](https://github.com/adamTrz/agentflows/pull/491), 2026-12-16 |

- **#546 and #541** change only flow files, sims, SPEC.md and the T3 hash fixture. Neither touches the test that failed, and #550's fix for #548 changed only the test's wait. So the red on `20e32b2` didn't come from #546's diff, and #541 didn't break main either. What #546 did show: it merged 18 min after it opened and 2 min after Sentinel's second set of findings (both deferred to #485 with replies). That was within the rules, but it left no time for main's CI on #541 (`e334a3d`, merged 3 min before #546 opened) to finish first.
- **The skipped axis is test determinism.** The test behind #548 came from #491, which had a local review and Sentinel. Neither mentions timing, races or waits: no review text on #491 matches "flaky", "race", "timing" or "deterministic". The earlier flaky-test fix [#467](https://github.com/adamTrz/agentflows/pull/467) merged after Sentinel rated it "3 of 4 met": its server test "raises the keep-alive timeout rather than replacing a fixed timing". The same class came back as #531–#534. Neither `review-rules.md` nor any other written rule says a test must wait on a signal, so a reviewer following the rules can't block on it. It can only be a judgement call.
- **The merges onto a red main** were the second gap: no rule checked main's state before 2026-12-18. #553 adds that check to merging.md.

## Patterns

- **P1. The gate held where a script checks it, and slipped where a person types it.** Heads stopped going unreviewed once Sentinel ran on every PR. The misses since then all sit in hand-written steps: a review with the wrong prefix or no inline threads, a merge comment's reviewer, a merge from the maintainer's own session without the gate script (#458's skipped CI, #539, #545), and main's state.
- **P2. Ready PRs wait for the next session.** Agent work stops when the orchestrator's session stops, and the sweep that would pick PRs up was disabled. Most waits over 2 h were a PR that was ready except for a review delegate or a merge.
- **P3. Flaky tests are a review blind spot.** All 6 main reds were timing tests, written and reviewed under rules that don't mention test determinism.
- **P4. Speed after the last finding.** #458 merged 46 s after a new Sentinel thread, #186 9 s after its author asked for a review, #546 2 min after new Sentinel findings. The conversation-resolution ruleset now blocks the first case, but not the other two.

## Proposals, ranked

### 1. Post every local review through `post-local-review.sh`, which enforces the format (S)

- **Target:** `scripts/post-local-review.sh` (#552), the Local review section of merging.md (#553), and the review brief row in orchestrator.md.
- **Change:** The script is the only way to post a review that counts. It writes `Local review of <full head SHA> by <reviewer thread id>` as the first line, pins `commit_id` to that head, posts each finding as an inline comment, and refuses when the reviewer thread is the author's or the merger's (#552 already does this last part).
- **Evidence:** 42 period-A reviews with a short SHA or another prefix; #433, #434 and #446 with lost or misplaced bodies; 0 inline local-review threads in period B; delegate signatures with no thread id in period C.
- **Signal:** metric 1a (target 0) and local-review findings that become threads.
- **Recommendation:** do it as part of #552 and #553.
- **Door:** two-way for the script, if the maintainer agrees `post-local-review.sh` isn't a door (the question open on #552); the merging.md wording is one-way (#553).

### 2. One gate report for every merge, the maintainer's included (S)

- **Target:** merging.md (#553) and the handoff format in orchestrator.md.
- **Change:** Before any merge, the orchestrator runs every gate check on the current head and pastes the output: `agent-review.sh reviewed`, `open-threads`, `merge-gate.sh ci`, `sentinel.sh ok`, `route`, and main's latest CI run. A one-way-door handoff carries that same report, so the maintainer sees both heads, CI and main's state at once. The merge comment is generated from the report, with the reviewer taken from the review's first line and the reviewed SHA from its `commit_id`, never typed.
- **Evidence:** #458 (only skipped CI runs), #539 and #545 (stale review), 6 merges onto a red main, 13 merge comments with the wrong reviewer or SHA.
- **Signal:** metrics 1b, 3, 5 and 6c (target 0).
- **Recommendation:** fold this into #553 before it merges. It already adds the main-green check and the two-head handoff.
- **Door:** one-way (merging.md).

### 3. A written rule that tests wait on signals, and a review check for it (S)

- **Target:** AGENTS.md (one line in the testing guidance) and `docs/agents/review-rules.md` (one bullet under Standards · hard violation).
- **Change:** "A new or changed test waits on a signal the code under test gives: a file written, a log line, an event. It never waits on a fixed sleep, a wall-clock bound, or a port it freed." Once that rule is written, a review can mark a breach as a hard violation and block on it.
- **Evidence:** all 6 main reds were timing tests; #548's test came from #491, and no review mentioned timing; #467 merged with Sentinel's "Partly" on the timing fix; #531–#534 came back.
- **Signal:** main reds from flaky tests (6 in this window, target 0), and new flaky-test issues.
- **Recommendation:** do it. #550's pattern is the example to cite.
- **Door:** two-way (neither file is on the door list).

### 4. Turn the idle sweep back on, with a morning pass and a Sentinel-failure rule (S)

- **Target:** the orchestrator's scheduled tasks and orchestrator.md (Sweep and Sentinel results).
- **Change:**
  - Turn the 2-hourly sweep back on, pointed at the current orchestrator.md section.
  - Add a fixed morning pass that starts review delegates for every PR Sentinel approved overnight, before any new feature work.
  - When Sentinel reports `Review failed`, re-request within the next sweep, as orchestrator.md already says. Don't wait for the next batch.
- **Evidence:** 23 PRs waited over 2 h overnight, the longest 18.1 h (#462); the 2026-12-15 batch waited 4.3 h after Sentinel failures; the sweep was disabled (#515, point 3).
- **Signal:** metrics 4 and 4a (target under 2 h in working hours, and nothing left from the night before by 09:00).
- **Recommendation:** do it. It's a settings change plus one paragraph.
- **Door:** two-way.

### 5. Hold the merge 10 minutes after the newest review or Sentinel finding (S)

- **Target:** merging.md, condition 2.
- **Change:** The orchestrator doesn't merge until 10 minutes after the newest review comment or Sentinel result on the head, and every thread posted in that time has a reply. When an author thread has just asked for a review, the PR isn't ready, whoever merges it.
- **Evidence:** #458 (46 s), #186 (9 s after "needs a local review"), #546 (2 min), and #423, whose round landed after the merge.
- **Signal:** merges within 10 min of a new finding (4 here).
- **Recommendation:** the ruleset now covers the unresolved-thread case. Take the 10-minute hold only if the maintainer wants the extra margin, since it slows every merge a little.
- **Door:** one-way (merging.md).

### 6. Close out the post-merge findings this retro found (S)

- **Target:** #423, #458 and #485.
- **Change:**
  - Answer #423's three post-merge threads, including the hard violation about the Merge Danger line.
  - Check that #458's Sentinel Minor (AGENTS.md pointing at workflow.md) was fixed by #459.
  - Resolve the answered threads on #93 and #98.
- **Evidence:** section 2.
- **Signal:** metric 2 drops to 0 for this window.
- **Recommendation:** do it as one small housekeeping task.
- **Door:** two-way.

## What went well

- The re-review rule (#85) held: 4 unreviewed heads in 210, all before Sentinel was installed, against 10 of 12 in retro 1.
- CI passed on 209 of 210 merged heads, and `verify-node24` ran on every head after #450.
- Merge comments got more precise as the window went on: from #400 they name the head a review covered, and from #541 they name the reviewed head and the main commit separately.
- Reviewer separation took effect within hours of the decision (#541 on), and the first handoff under the 2026-12-18 rule named both heads.
- The flaky tests behind the main reds were collected (#531–#534, #548) and fixed together in #550, with the pattern written down in the commit.
