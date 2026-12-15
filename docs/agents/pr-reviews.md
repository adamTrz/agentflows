# PR reviews

Read this after you open a PR, to answer its reviews: step 6 of the [pipeline](workflow.md). When a CI round is skipped or fails, or the PR edits `agent-review.yml`, read [ci-review-limits.md](ci-review-limits.md).

6. **Agent review**: wait for Apex Sentinel's review and answer it, then request the CI review and answer it, as in [Agent review](#agent-review). Done when the PR has `agent-ready-to-merge`, or, for a PR the CI review can't run on, when the [local review](merging.md#local-review) is answered.

## Agent review

The `Agent review` workflow (`.github/workflows/agent-review.yml`) reviews a PR with `mattpocock-skills:code-review` when the PR gets the `agent-needs-review` label. The reviewer is Callstack Apex by default. The repo variable `REVIEW_PROVIDER=claude` switches it to Claude Sonnet 5.5; `scripts/setup-agent-review.sh` sets it up. The reviewer runs in a job with a read-only token and can't post anything. A later job posts its findings as inline comments and a summary comment, both as `github-actions[bot]`, and sets the next label. The summary carries the round marker. Only the workflow can post as `github-actions[bot]`, so nobody else can fake a round. Why Apex: Adam wants CI reviews on Apex, with his Claude seat as a one-variable fallback. The header of `agent-review.yml` explains how the workflow guards itself.

**Apex Sentinel**, Callstack's AI pull request reviewer, also reviews every agent PR, before our rounds. It goes first because it re-reviews each push by itself, for free and with no cap, while one of our rounds takes about 15 minutes and is capped at 3: with ours last, a Sentinel fix never spends a round. It is installed on this repo as a GitHub App, and every agent PR is opened as `adamTrz`, the account that connected it, so Sentinel reviews each new commit on its own: a full review of the first one, a narrowed review of each later push. It posts a check named `Apex Sentinel`, a summary comment and inline findings. Its name is set in `scripts/sentinel.sh` and nowhere else: the bot login, which is also the App slug. Every other mention in this file uses `$sentinel`. To move to the production App, change that script. The check name `Apex Sentinel` is the same on both. Run the gate scripts (`sentinel.sh`, `agent-review.sh`, `merge-gate.sh`) from a fresh checkout of `origin/main`, never from the working checkout, since a PR can edit them. Set it up, with the login, once per shell: `git fetch -q origin main && gate=$(mktemp -d)/gate && git worktree add -q --detach "$gate" origin/main && sentinel=$("$gate"/scripts/sentinel.sh login)`.

`"$gate"/scripts/sentinel.sh ok <sha>` prints `ok` only when the newest `Apex Sentinel` check run from the Sentinel App on that commit has completed with `success`. It reads the newest so that a re-review of the same head (`@$sentinel review`) can pass. Otherwise it prints the reason, and no run at all holds the merge too. The `app.slug` filter drops a same-named check from a workflow or another App, which anyone with write access could post. Only `success` passes: `request_changes`, `block`, Skipped and Review failed all hold, and Draft means Sentinel hasn't reviewed yet. A grey (neutral) approve, which follows a `dislike`, passes GitHub but not this check. That costs nothing, because agents never dislike. If Adam dislikes a finding himself, he can merge himself. A green Sentinel check is not the review that condition 1 in [Merging](merging.md) asks for.

[review-rules.md](review-rules.md) sets what the reviewer may block on; the workflow reads it from `main`. Each finding is either blocking (an inline comment, or a summary line when it has no line to go on) or a note (summary only, under `### Notes`). Only blocking findings count toward `agent-changes-requested`.

- **Docs-only PRs** (every changed file ends in `.md`, and none is `AGENTS.md` or under `docs/agents/`): only Spec wrong or missing findings and Standards hard violations block: false claims, contradicted rules, wrong status. Judgement calls on wording are notes.
- **Round 2 on**: the reviewer's fixed point is the SHA the last round reviewed, not the base branch. It comments inline only on lines changed since then, or again on an existing thread whose reply or fix doesn't hold, and raises no new judgement calls on unchanged lines. After a rebase, a force-push that drops that SHA, or a merge into the branch, the round reviews the whole PR again.

| Label | Meaning | Next move |
|---|---|---|
| `agent-needs-review` | A review round is requested, or the last run was skipped or didn't finish (its comment says why) | Wait for a requested round. After a run that didn't finish, answer any inline comments it posted, then remove and re-add the label. After a skip, see [Limits](ci-review-limits.md) |
| `agent-reviewing` | The round is running | Wait |
| `agent-changes-requested` | The round left blocking findings | Author answers every thread, then re-requests |
| `agent-reviewed` | No blocking findings (notes may remain), or no commits since the last round's findings were answered | The orchestrator (the agent that hands tickets to other agents, tracks their PRs and merges them) checks the threads |
| `agent-ready-to-merge` | Every thread is answered and resolved, and `"$gate"/scripts/sentinel.sh ok` printed `ok` on the same head | The orchestrator checks and merges, as in [Merging](merging.md) |
| `ready-for-human` | A second Sentinel review held the merge before round 1, round 3 left blocking findings, a request came after round 3, the run failed, a second run didn't finish before a round completed, or the repo has no auth secret; or the PR opens a [one-way door](merging.md#one-way-doors) | Tell the orchestrator; it handles it as in [Orchestrator](orchestrator.md) |

### Author agent

Sentinel reviews first, then our rounds. Open the PR ready for review, not as a draft: Sentinel starts on it by itself.

1. **Watch the PR**: use `watch_pull_request` and `until: "merged"`. The default `until` stops at checks, before the reviews land.
2. **Sentinel first**: wait until `"$gate"/scripts/sentinel.sh ok <head>` prints `ok` (see [Apex Sentinel](#agent-review)). A first review takes about 4 minutes, and at most 490 seconds. For any other result, see [Sentinel results](orchestrator.md). Answer its threads as in steps 3 and 4. Each fix push gets a narrowed review by itself, so wait for it again. Don't push while Sentinel is reviewing: a push supersedes the running review.
3. **Answer every thread**, from either reviewer: either fix each finding or reply with the reason you won't. Reply on the thread itself, never as a top-level comment. A fix gets a reply too, such as `Fixed in <sha>`. Notes in our summary need no answer; take them or leave them. For a Sentinel thread:
   - Start the reply with the mention, as the first thing in the comment (set `sentinel=$("$gate"/scripts/sentinel.sh login)` once per shell): `@$sentinel Fixed in <sha>`, `@$sentinel Deferred to #<n>`, or `@$sentinel <the reason it won't be fixed>`. For example: `gh api repos/adamTrz/agentflows/pulls/<n>/comments/<id>/replies -f body="@$sentinel Fixed in <sha>"`. Sentinel reads every reply from the author but acts only on one that opens with the mention. Then it records the finding as fixed or deferred in its next summary.
   - Sentinel answers at most 10 replies and re-checks a day per PR. Past that it reacts 😕. The reply still stands as our record, so don't post it again.
   - A minor or nit never turns the check red: an approve can carry open minors, as on #271 and #281. So condition 2 in [Merging](merging.md) (every thread answered and resolved) is what holds them. Sentinel posts a major it couldn't verify as a minor, so judge a minor by its content, not its label.
   - Never reply `note`, `pivot`, `dislike` or `like`, and never comment `stop`. Only Adam decides that a finding is wrong, dismissed or stopped.
4. **Resolve the threads you handled**: do it after the reply is posted and any fix is pushed. Sentinel never resolves a thread itself. Leave a thread open only when it needs Adam, and say so in the reply.
5. **Our rounds**:
   - Request round 1 with `gh pr edit <n> --add-label agent-needs-review` once `"$gate"/scripts/sentinel.sh ok` prints `ok` on the head, or Sentinel's result is Skipped (its daily budget is spent: our round may run, and the merge still waits for Sentinel). `npm run verify` must also pass, and the body must close its issue.
   - On `agent-changes-requested`, answer as in steps 3 and 4. Sentinel reviews your fix push by itself: it carries majors, blockers and open findings, and it counts a new minor or nit on code the push left alone in its summary without posting it. Wait for that review, and fold any new Sentinel finding into the same fix push, so one round covers both reviewers' fixes.
   - Then re-request: remove the label in case it's still there (`gh pr edit <n> --remove-label agent-needs-review`), then add it again with `gh pr edit <n> --add-label agent-needs-review`. Do this even if you only replied. With no new commits, the workflow marks the PR `agent-reviewed` without another round. With new commits, the round reviews them ([Merging](merging.md), condition 3). After round 3, ask the orchestrator for a [local review](merging.md#local-review) instead.

The cap is 3 rounds, counted from the workflow's summary comments. Failed and skipped runs post no summary, so they don't count. Neither does a run whose reviewer returned before both axes reported, or whose time budget refused a call (see [Limits](ci-review-limits.md)): it never sets `agent-reviewed`. If round 3 leaves blocking findings, the PR goes to `ready-for-human`, and so does any request after round 3.

Before round 1, Sentinel has a cap too. Count its reviews on the PR whose verdict is `request_changes` or `block`. Approves, incomplete reviews (see [Sentinel results](orchestrator.md)), Review failed and pushes that only fixed our reviewer's findings don't count. At the second one before round 1, the orchestrator labels the PR `ready-for-human`. Once our rounds start, our 3-round cap governs. Re-requesting Sentinel by hand doesn't reset the count. Run `"$gate"/scripts/sentinel.sh holds <n>` before round 1. No `request_changes` or `block` run has been seen on this repo yet, so it doesn't parse the verdict: it prints one line per completed run that held the merge, with its conclusion and title, and you count the verdicts among them by reading the titles. A run whose title you can't place counts, so the cap errs toward Adam.

To list the threads, with each thread's `id` and each comment's `databaseId`: `"$gate"/scripts/agent-review.sh threads <n>`.

To reply to a thread, then resolve it:

```sh
gh api repos/adamTrz/agentflows/pulls/<n>/comments/<first comment databaseId>/replies -f body='Fixed in <sha>: ...'
gh api graphql -F id=<thread id> -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }'
```
