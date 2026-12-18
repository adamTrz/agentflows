# Merging

Read this when you merge a PR (the orchestrator) or run a local review: step 7 of the [pipeline](workflow.md). After a two-way merge, see [Sampled merges](orchestrator.md#sampled-merges).

This is the one merge gate. Other docs and agent memory point here rather than restate it. It exists so that no unreviewed or untested commit reaches `main`.

Who may merge, and which PRs:

- Nobody but Adam merges the release-please PR: merging it tags the release and stages it on npm for Adam to approve, and a published version can't be undone.
- Adam merges a PR that opens a [one-way door](#one-way-doors). The orchestrator merges only when the routing check there prints `two-way` on the head it merges; the merge snippets below run it.
- The orchestrator merges every other agent PR. The PR's author never merges its own PR. If the agent that opened the PR is also the only orchestrator, nobody may merge it: leave it for Adam.
- An agent opened the PR. Both checks must pass:
  - **It is ours**: the author is `adamTrz` and the head branch is in `adamTrz/agentflows`, not a fork. Anyone can write the two signals below into a fork PR, so a PR from another account or from a fork is never an agent PR. This must print `true`:

    ```sh
    gh pr view <n> --json author,headRepositoryOwner,headRepository,isCrossRepository --jq '.author.login == "adamTrz" and .headRepositoryOwner.login == "adamTrz" and .headRepository.name == "agentflows" and (.isCrossRepository | not)'
    ```
  - **An agent wrote it**: every agent PR here is opened as `adamTrz`, so the author can't tell an agent from Adam; either signal counts:
    - a commit carries a `Co-Authored-By:` trailer naming a model: `gh pr view <n> --json commits --jq '[.commits[].messageBody | scan("(?im)^Co-Authored-By: .*(Claude|Copilot|GPT|noreply@anthropic\\.com)")] | length'` prints more than 0;
    - the PR body contains the `🤖 Generated with` footer: `gh pr view <n> --json body --jq '.body | test("🤖 Generated with")'` prints `true`.

  Not ours, or neither signal: don't merge it as an agent PR; comment why and leave it for Adam.

The orchestrator may merge an agent PR only when all 5 conditions hold. Start by reading the head, and make a fresh checkout of `origin/main` to run the gate scripts from:

```sh
head=$(gh pr view <n> --json headRefOid --jq .headRefOid)
git fetch -q origin main && gate=$(mktemp -d)/gate && git worktree add -q --detach "$gate" origin/main
```

The gate scripts run from `$gate`, never from the PR's branch or an old checkout, since a PR can edit them. If the checkout failed, every check fails and the merge holds. Remove it when done: `git worktree remove --force "$gate"`.

1. **A reviewer other than the author reviewed it**: a CI review round, or a [local review](#local-review) by a different agent. A CI round can't be faked: only the workflow posts as `github-actions[bot]`. A local review can't be machine-checked, since every review posts as `adamTrz`: the orchestrator checks that the thread it names isn't the one it gave the ticket to, and names that thread in the merge comment. `"$gate"/scripts/agent-review.sh reviewed <n>` lists every reviewed SHA, CI review rounds first, then local reviews; it must print at least one.

2. **Every review thread has a reply and is resolved, and none is waiting on Adam**: a thread that waits on Adam stays open, so this covers it. `"$gate"/scripts/agent-review.sh open-threads <n>` must exit 0 and print nothing.

3. **Every commit pushed after the last review was reviewed again.** A fix commit is unreviewed until a new round covers it: another CI review round while rounds remain, otherwise a [local review](#local-review) from the last reviewed SHA. Checked together with condition 4: the head must be a reviewed SHA, and a reviewed head covers every commit before it.

4. **The head it merges is the one the last review covered, and CI passed on it.** Both must print `ok`:

   ```sh
   "$gate"/scripts/agent-review.sh reviewed <n> | grep -qx "$head" && echo ok || echo "head ${head:0:7} not reviewed"
   "$gate"/scripts/merge-gate.sh ci "$head"
   ```

   This reads both `verify` and `verify-node24` (Node 24, the lowest Node `engines` allows), so a change that breaks only on Node 24 holds the merge too. A run the `edited` event skips doesn't count; at least one run must have passed, and none failed.

5. **Apex Sentinel passed on the head it merges.** `"$gate"/scripts/sentinel.sh ok "$head"` must print `ok`.

   Anything else holds the merge; [Sentinel results](orchestrator.md#sentinel-results) says what to do with each one. This also keeps a merge from cancelling a review that is still running, as on #272. A PR that was open before Sentinel was installed, or whose head Sentinel hasn't reviewed, gets `gh pr comment <n> --body "@$sentinel review"` first (with `sentinel=$("$gate"/scripts/sentinel.sh login)`). Sentinel doesn't review a bot's PR, such as release-please's, on its own; Adam merges that one, so this condition doesn't apply to it. Sentinel ignores untrusted authors and `agent-review.yml` skips fork PRs, so an outsider's PR gets neither reviewer and goes to Adam, as above.

Labels are advisory: anyone with write access can set `agent-ready-to-merge`, and the workflow never sets it. So the orchestrator runs the 5 checks itself, then squash merges that exact head and says which SHA was reviewed:

```sh
route=$("$gate"/scripts/merge-gate.sh route <n>)
if [ -n "$head" ] && [ "$route" = two-way ] && [ "$("$gate"/scripts/sentinel.sh ok "$head")" = ok ] && gh pr merge <n> --squash --match-head-commit "$head"; then
  gh pr comment <n> --body "Merged ${head:0:7}: reviewed at that SHA (by <reviewer>), threads resolved, CI green on it."
fi
```

Run this in the same shell as the checks, so `$head` is the SHA they checked and `$gate` the checkout they ran from. `route` (the routing check in [One-way doors](#one-way-doors)) refuses the merge unless it prints `two-way`, `sentinel.sh ok` refuses it unless Sentinel still passes on `$head`, and `--match-head-commit` refuses it if a commit landed after the checks.

**Code-owner paths**: a PR touching a path in `.github/CODEOWNERS` needs a code-owner review, and the only code owner is `adamTrz`, the account every agent PR is opened as. GitHub doesn't let an author approve their own PR. Whether the merge above still goes through depends on the `main` ruleset's bypass list and the merging login. So the orchestrator works in this order, in the same shell, so `$head` is the SHA every step checked:

1. **Check it may merge the PR at all.** Every check in this section passes: both checks under **An agent opened the PR** (**It is ours** and **An agent wrote it**), and all 5 conditions; the routing check in [One-way doors](#one-way-doors) prints `two-way` on `$head`; and it isn't the release-please PR. If any of these fails, it doesn't merge. Adam merges one-way doors and the release-please PR. A PR that isn't an agent PR goes to Adam with a comment saying why. A `no Door line` result goes back to the author, as [One-way doors](#one-way-doors) says.
2. **Run the merge above.**
3. **If `gh` refuses it, use `--admin` only when the refusal is the code-owner rule.** `gh` doesn't say which rule blocked a merge, and the ruleset also requires `pr-title`, which the 5 conditions don't check. So `"$gate"/scripts/merge-gate.sh code-owner <n> "$head"` must succeed first: GitHub still wants a review, and every required check passed on `$head`. If it fails, don't merge; hand the PR to Adam. If it succeeds, run the same merge with `--admin`, keeping `--match-head-commit` and the merge comment:

   ```sh
   route=$("$gate"/scripts/merge-gate.sh route <n>)
   if "$gate"/scripts/merge-gate.sh code-owner <n> "$head" && [ "$route" = two-way ] && [ "$("$gate"/scripts/sentinel.sh ok "$head")" = ok ] && gh pr merge <n> --squash --admin --match-head-commit "$head"; then
     gh pr comment <n> --body "Merged ${head:0:7} with --admin (code-owner rule): reviewed at that SHA (by <reviewer>), threads resolved, CI green on it."
   fi
   ```

   `--admin` is for that refusal only, never for a PR that failed step 1.

Why: CODEOWNERS guards outsiders' PRs; the gate above guards agent PRs. Adam chose the option "Agents may use --admin" on 2026-12-08, in chat with the chief of staff (as relayed in #247).

## One-way doors

A one-way door is a change that users, their flow files or open runs build on, so a revert doesn't undo it. Adam merges those. Flows' one-way doors, with the paths that define them:

| Door | Paths |
|---|---|
| The flow file format (`agentflows/v1`) | `src/model/flow.ts`, `src/model/validate.ts` |
| The step-name contract (SPEC 3.3): renaming steps breaks the resume and replay of open runs | `src/runtime/interpreter.ts` |
| The run-folder layout that resume reads (`start.json`, `log.jsonl`, `run.json`) | `src/model/run.ts`, `src/runner/runner.ts`, `src/runner/host.ts`, `src/runner/agents.ts` (the `start.json` agent fields), `src/server/runner-folders.ts` |
| `.agentflows/project.json` | `src/home.ts` |
| The CI workflows | `.github/workflows/` |
| How Sentinel reviews this repo | `sentinel.config.yaml` |
| The merge gate's scripts | `scripts/merge-gate.sh`, `scripts/sentinel.sh`, `scripts/agent-review.sh` |
| The merge gate's rules | `docs/agents/merging.md` |
| When CI skips the tests: the docs-only fast path | `scripts/docs-only.sh` |
| Architecture decisions | `docs/adr/` |
| The npm package name and bin, and CLI flags | none listed: `package.json` and `src/cli.ts` change for other reasons too, so the author names these in Merge Danger |

Sentinel reads `sentinel.config.yaml` only from `main`, so a PR can't change its own review; the door guards the merged file, which sets how Sentinel reviews every later PR. CODEOWNERS alone doesn't guard it, since the orchestrator may merge code-owner PRs with `--admin`. Adam agreed this door on 2026-12-09 ("yes", in chat with the chief of staff, recorded on #285).

The merge gate's scripts are a door for the same reason: the orchestrator runs `main`'s copy on every later PR, so a PR that edits them changes the gate for all of them. This file holds the gate's rules, so it is a door too; the other step files aren't. Adam agreed this door on 2026-12-16 ("yes i agree", in chat with the chief of staff, recorded on #468).

The docs-only fast path's allow-list is a door for the same reason: CI runs `main`'s copy on every later PR, and a path on it skips `npm ci` and `npm run verify` (#538). Adam agreed this door on 2026-12-18 ("agree", in chat with the chief of staff).

The listed run-folder files write the run folder or define its types. Readers such as `src/server/server.ts`, `agent-runs.ts` and `cleanup.ts` aren't listed: a layout change has to change a writer or a type first. The paths are whole files, so a PR that touches one goes to Adam even when it leaves the format alone; Adam narrows the list if that costs too much.

The routing check, `"$gate"/scripts/merge-gate.sh route <n>`, reads the diff and the Door line in Merge Danger (its format: [pr.md](pr.md), The Door line). It prints `two-way`, `one-way: <reason>` or `no Door line: back to the author`. Its door paths are the Paths column above: change both together. Run it once per check, as `route=$("$gate"/scripts/merge-gate.sh route <n>)`, and act on `$route`.

The orchestrator runs it on `agent-reviewed`, before the label swap, after reading `head` as in [Merging](#merging). The merge snippets run it again right before `gh pr merge`, since a later commit can open a door:

- `two-way`: carry on as in [Orchestrator](orchestrator.md) and [Merging](#merging).
- `one-way`: hold the PR for Adam and tell him which door, naming the head the check ran on. Take the reason from that same output, without running the check again: `reason=${route#one-way: }`. This works at both call sites, whichever label it has:

  ```sh
  gh pr edit <n> --remove-label agent-reviewed --remove-label agent-ready-to-merge --add-label ready-for-human
  gh pr comment <n> --body "One-way door: $reason. Held at ${head:0:7}. Over to Adam to merge."
  ```

  The review and the thread answers still go on as usual; only the merge is Adam's.
- `no Door line`: the body didn't go through `/pr`. `gh pr edit <n> --remove-label agent-reviewed --remove-label agent-ready-to-merge --add-label agent-changes-requested`, and tell the author to add the Merge Danger section.

A PR is held at a one-way door when its newest `One-way door:` comment names the PR's current head. Any push moves the head, so it ends the hold, even a push of a commit made before the comment. `"$gate"/scripts/merge-gate.sh held <n>` prints `true` for a held PR.

## Local review

A local review stands in for a CI round in three cases: the 3 rounds are used up, the PR edits `agent-review.yml`, or a CI run failed and the orchestrator chose it over a re-request. Every other line that mentions a local review links here. A different agent (not the author) runs it. It runs `/code-review <last reviewed sha>` (or `/code-review origin/main` when nothing was reviewed yet) and posts the result as one PR review pinned to the head it reviewed, not to the fixed point. Each finding is an inline comment, so it becomes a thread the author answers as in [Author agent](pr-reviews.md#author-agent):

```sh
gh api repos/adamTrz/agentflows/pulls/<n>/reviews --input review.json
# review.json: {"commit_id": "<head sha it reviewed>", "event": "COMMENT",
#   "body": "Local review of <head sha it reviewed> by <thread>: <summary, or no findings>",
#   "comments": [{"path": "docs/x.md", "line": 12, "body": "<finding>"}]}
```

The body must start with `Local review of `: that is what the check in condition 1 reads, with the review's `commit_id`. Every review posts as `adamTrz`, so GitHub can't show who wrote it: the orchestrator checks that the `<thread>` it names isn't the author's thread. A fix commit after a local review needs another local review, from the SHA that review covered.
