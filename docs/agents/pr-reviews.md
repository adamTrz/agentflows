# PR reviews

Read this after you open a PR, to answer its reviews: step 6 of the [pipeline](workflow.md). CI review rounds run only as the fallback for a [Sentinel outage](orchestrator.md#sentinel-outage); for one of those, read [ci-review-limits.md](ci-review-limits.md) too.

6. **Agent review**: wait for Apex Sentinel's review and answer it, then answer the [local review](merging.md#local-review), as in [Author agent](#author-agent). Done when both reviewers' threads are answered and resolved, and the last local review covers the head.

## Agent review

Every agent PR gets two reviews: Apex Sentinel's, then a [local review](merging.md#local-review). Local reviews replaced the CI review rounds on 2026-12-13 (#515). A local review comes from a review delegate, a thread that is neither the author's nor the merger's. The delegate runs `/code-review` under [review-rules.md](review-rules.md) and posts the result with `scripts/post-local-review.sh`. The CI review workflow, `agent-review.yml`, now runs only as the fallback for a [Sentinel outage](orchestrator.md#sentinel-outage). [ci-review-limits.md](ci-review-limits.md) covers its labels, its round cap and its limits.

**Apex Sentinel**, Callstack's AI pull request reviewer, reviews every agent PR before the local review. It goes first because it re-reviews each push by itself, for free and with no cap, while a local review costs a delegate's run. With the local review last, a Sentinel fix never needs a second local review. It is installed on this repo as a GitHub App, and every agent PR is opened as `adamTrz`, the account that connected it, so Sentinel reviews each new commit on its own: a full review of the first one, a narrowed review of each later push. It posts a check named `Apex Sentinel`, a summary comment and inline findings. Its name is set in `scripts/sentinel.sh` and nowhere else: the bot login, which is also the App slug. Every other mention in this file uses `$sentinel`. To move to the production App, change that script. The check name `Apex Sentinel` is the same on both. Run the gate scripts (`sentinel.sh`, `agent-review.sh`, `merge-gate.sh`) from a fresh checkout of `origin/main`, never from the working checkout, since a PR can edit them. Set it up, with the login, once per shell: `git fetch -q origin main && gate=$(mktemp -d)/gate && git worktree add -q --detach "$gate" origin/main && sentinel=$("$gate"/scripts/sentinel.sh login)`.

`"$gate"/scripts/sentinel.sh ok <sha>` prints `ok` only when the newest `Apex Sentinel` check run from the Sentinel App on that commit has completed with `success`. It reads the newest so that a re-review of the same head (`@$sentinel review`) can pass. Otherwise it prints the reason, and no run at all holds the merge too. The `app.slug` filter drops a same-named check from a workflow or another App, which anyone with write access could post. Only `success` passes: `request_changes`, `block`, Skipped and Review failed all hold, and Draft means Sentinel hasn't reviewed yet. A grey (neutral) approve, which follows a `dislike`, passes GitHub but not this check. That costs nothing, because agents never dislike. If Adam dislikes a finding himself, he can merge himself. A green Sentinel check is not the review that condition 1 in [Merging](merging.md) asks for.

[review-rules.md](review-rules.md) sets what a reviewer may block on, in a local review and in a CI round alike. Each finding is either blocking (an inline comment, or a summary line when it has no line to go on) or a note (summary only, under `### Notes`).

- **Docs-only PRs** (every changed file ends in `.md`, and none is `AGENTS.md` or under `docs/agents/`): only Spec wrong or missing findings and Standards hard violations block: false claims, contradicted rules, wrong status. Judgement calls on wording are notes.
- **A re-review**: the reviewer's fixed point is the SHA the last review covered, not the base branch. It comments inline only on lines changed since then, or again on an existing thread whose reply or fix doesn't hold, and raises no new judgement calls on unchanged lines. After a rebase, a force-push that drops that SHA, or a merge into the branch, it reviews the whole PR again.

**Labels**: a local review sets none, so labels don't track a PR's review. The labels still used on PRs:

- `ready-for-human`: the PR is held for Adam, at a [one-way door](merging.md#one-way-doors) or because a reviewer's cap ran out. Tell the orchestrator; it handles it as in [Orchestrator](orchestrator.md).
- `adam-sample`: a two-way merge sampled for Adam ([Sampled merges](orchestrator.md#sampled-merges)).
- `autorelease: pending`: the release-please PR.
- `agent-needs-review`, `agent-reviewing`, `agent-changes-requested` and `agent-reviewed`: the CI review workflow's, used only during a Sentinel outage. [ci-review-limits.md](ci-review-limits.md) says what each one means.
- `agent-ready-to-merge`: advisory only. No workflow sets it, and the merge gate never reads it.

### Author agent

Sentinel reviews first, then a local review.

1. **Watch the PR**: use `watch_pull_request` and `until: "merged"`. The default `until` stops at checks, before the reviews land.
2. **Sentinel first**: wait until `"$gate"/scripts/sentinel.sh ok <head>` prints `ok` (see [Apex Sentinel](#agent-review)). A first review takes about 4 minutes, and at most 490 seconds. For any other result, see [Sentinel results](orchestrator.md#sentinel-results). Answer its threads as in steps 3 and 4. Each fix push gets a narrowed review by itself, so wait for it again. Don't push while Sentinel is reviewing: a push supersedes the running review.
3. **Answer every thread**, from either reviewer: either fix each finding or reply with the reason you won't. Reply on the thread itself, never as a top-level comment. A fix gets a reply too, such as `Fixed in <sha>`. Notes in our summary need no answer; take them or leave them. For a Sentinel thread:
   - Start the reply with the mention, as the first thing in the comment (set `sentinel=$("$gate"/scripts/sentinel.sh login)` once per shell): `@$sentinel Fixed in <sha>`, `@$sentinel Deferred to #<n>`, or `@$sentinel <the reason it won't be fixed>`. For example: `gh api repos/adamTrz/agentflows/pulls/<n>/comments/<id>/replies -f body="@$sentinel Fixed in <sha>"`. Sentinel reads every reply from the author but acts only on one that opens with the mention. Then it records the finding as fixed or deferred in its next summary.
   - Sentinel answers at most 10 replies and re-checks a day per PR. Past that it reacts 😕. The reply still stands as our record, so don't post it again.
   - A minor or nit never turns the check red: an approve can carry open minors, as on #271 and #281. So condition 2 in [Merging](merging.md) (every thread answered and resolved) is what holds them. Sentinel posts a major it couldn't verify as a minor, so judge a minor by its content, not its label.
   - Never reply `note`, `pivot`, `dislike` or `like`, and never comment `stop`. Only Adam decides that a finding is wrong, dismissed or stopped.
4. **Resolve the threads you handled**: do it after the reply is posted and any fix is pushed. Sentinel never resolves a thread itself. Leave a thread open only when it needs Adam, and say so in the reply.
5. **The local review**:
   - Ask the orchestrator for it once `"$gate"/scripts/sentinel.sh ok` prints `ok` on the head, or Sentinel's result is Skipped (its daily budget is spent: the local review may run, and the merge still waits for Sentinel). `npm run verify` must also pass, and the body must close its issue. Name the head in the request. Never review your own PR, or have a sub-agent of your thread review it: [Merging](merging.md) counts only a review from a thread that is neither the author's nor the merger's. The orchestrator hands it to a review delegate.
   - When it leaves findings, answer them as in steps 3 and 4. Sentinel reviews your fix push by itself: it carries majors, blockers and open findings, and it counts a new minor or nit on code the push left alone in its summary without posting it. Wait for that review, and fold any new Sentinel finding into the same fix push, so one local review covers both reviewers' fixes.
   - Then ask the orchestrator again, naming the new head. A fix commit needs another local review, from the SHA the last one covered ([Merging](merging.md), condition 3). When you only replied and pushed nothing, say so: the last review still covers the head.

Before the first local review, Sentinel has a cap. Count its reviews on the PR whose verdict is `request_changes` or `block`. Approves, incomplete reviews (see [Sentinel results](orchestrator.md#sentinel-results)), Review failed and pushes that only fixed the local reviewer's findings don't count. At the second one before the first local review, the orchestrator labels the PR `ready-for-human`. Re-requesting Sentinel by hand doesn't reset the count. Run `"$gate"/scripts/sentinel.sh holds <n>` before asking for the first local review. No `request_changes` or `block` run has been seen on this repo yet, so it doesn't parse the verdict: it prints one line per completed run that held the merge, with its conclusion and title, and you count the verdicts among them by reading the titles. A run whose title you can't place counts, so the cap errs toward Adam.

To list the threads, with each thread's `id` and each comment's `databaseId`: `"$gate"/scripts/agent-review.sh threads <n>`.

To reply to a thread, then resolve it:

```sh
gh api repos/adamTrz/agentflows/pulls/<n>/comments/<first comment databaseId>/replies -f body='Fixed in <sha>: ...'
gh api graphql -F id=<thread id> -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }'
```
