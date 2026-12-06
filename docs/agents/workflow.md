# Ticket-to-PR workflow

Every change reaches `main` through this pipeline, in order:

1. **Tickets**: `/to-tickets` breaks the work into tickets and publishes them as GitHub issues with native blocking links. Done when every ticket is an issue and every blocking edge is linked.
2. **Implement**: first claim each ticket with `gh issue edit <n> --add-assignee @me` (the **Claim** in [issue-tracker.md](issue-tracker.md#wayfinding-operations)), so two agents don't take the same one. Skip a ticket that already has an assignee or that an open PR already closes: `gh pr list --state open --json number,closingIssuesReferences --jq '.[] | select(any(.closingIssuesReferences[]; .number == <n>)) | .number'` prints that PR's number. Then `/implement` works the unblocked tickets. Done when they are committed to the branch and `npm run verify` passes.
3. **Review**: `/code-review` against the branch's base, unless `/implement` already ran it on the same diff. Done when every finding is fixed and committed, or noted in the PR body with the reason it was left.
4. **PR body**: `/pr` writes the body (Summary / Evidence / Merge Danger). Every PR body goes through `/pr`, including follow-ups and one-line fixes. After the `/pr` body, add `Closes #<n>` for each ticket the PR delivers, and `Stacked on #<n>` when it is stacked.
5. **Open the PR** with that body and a conventional-commit title (`feat: ...`, `fix(cli): ...`, `docs: ...`); PRs are squash merged, so the PR title becomes the one commit subject on `main` that release-please reads; the `pr-title` CI job checks it. End each agent commit with a `Co-Authored-By:` trailer naming the model; [Merging](#merging) reads it.
6. **Agent review**: request the CI review and answer it, as in [Agent review](#agent-review). Done when the PR has `agent-ready-to-merge`, or, for a PR the CI review can't run on, when the local review in [Limits](#limits) is answered.
7. **Merge**: see [Merging](#merging) for who merges and when.

If a skill is user-invoked only, read its `SKILL.md` and follow its steps.

## Agent review

The `Agent review` workflow (`.github/workflows/agent-review.yml`) reviews a PR with `mattpocock-skills:code-review` when the PR gets the `agent-needs-review` label. The reviewer is Callstack Apex by default. The repo variable `REVIEW_PROVIDER=claude` switches it to Claude Sonnet 5.5; `scripts/setup-agent-review.sh` sets it up. It posts each finding as an inline comment from `claude[bot]`, then the workflow posts a summary comment as `github-actions[bot]` and sets the next label. The summary carries the round marker. Only the workflow can post as `github-actions[bot]`, so nobody else can fake a round.

[review-rules.md](review-rules.md) sets what the reviewer may block on; the workflow reads it from `main`. Each finding is either blocking (an inline comment, or a summary line when it has no line to go on) or a note (summary only, under `### Notes`). Only blocking findings count toward `agent-changes-requested`.

- **Docs-only PRs** (every changed file ends in `.md`, and none is `AGENTS.md` or under `docs/agents/`): only Spec wrong or missing findings and Standards hard violations block: false claims, contradicted rules, wrong status. Judgement calls on wording are notes.
- **Round 2 on**: the reviewer's fixed point is the SHA the last round reviewed, not the base branch. It comments inline only on lines changed since then, or again on an existing thread whose reply or fix doesn't hold, and raises no new judgement calls on unchanged lines. After a rebase, a force-push that drops that SHA, or a merge into the branch, the round reviews the whole PR again.

| Label | Meaning | Next move |
|---|---|---|
| `agent-needs-review` | A review round is requested, or the last run was skipped or didn't finish (its comment says why) | Wait for a requested round. After a run that didn't finish, answer any inline comments it posted, then remove and re-add the label. After a skip, see [Limits](#limits) |
| `agent-reviewing` | The round is running | Wait |
| `agent-changes-requested` | The round left blocking findings | Author answers every thread, then re-requests |
| `agent-reviewed` | No blocking findings (notes may remain), or no commits since the last round's findings were answered | The orchestrator (the agent that hands tickets to other agents, tracks their PRs and merges them) checks the threads |
| `agent-ready-to-merge` | Every thread is answered and resolved | The orchestrator checks and merges, as in [Merging](#merging) |
| `ready-for-human` | Round 3 left blocking findings, a request came after round 3, the run failed, a second run didn't finish before a round completed, or the repo has no auth secret | Stop and tell the orchestrator or Adam |

### Author agent

1. **Request the review**: `gh pr edit <n> --add-label agent-needs-review`, once the PR is open, `npm run verify` passes and the body closes its issue.
2. **Watch the PR**: use `watch_pull_request` and `until: "merged"`. The default `until` stops at checks, before the review lands.
3. **Answer every thread**: on `agent-changes-requested`, either fix each finding or reply with the reason you won't. Reply on the thread itself, never as a top-level comment. A fix gets a reply too, such as `Fixed in <sha>`. Notes in the summary need no answer; take them or leave them.
4. **Resolve the threads you handled**: do it after the reply is posted and any fix is pushed. Leave a thread open only when it needs Adam, and say so in the reply.
5. **Re-request**: remove the label in case it's still there (`gh pr edit <n> --remove-label agent-needs-review`), then add it again with `gh pr edit <n> --add-label agent-needs-review`. Do this even if you only replied. With no new commits, the workflow marks the PR `agent-reviewed` without another round.

The cap is 3 rounds, counted from the workflow's summary comments. Failed and skipped runs post no summary, so they don't count. Neither does a run whose reviewer returned before both axes reported: it never sets `agent-reviewed`. If round 3 leaves blocking findings, the PR goes to `ready-for-human`, and so does any request after round 3.

### Limits

- **The workflow must be on `main`**: claude-code-action skips the run when `.github/workflows/agent-review.yml` differs from `main`'s copy. It posts "Agent review skipped" and puts `agent-needs-review` back.
- **Debugging a stalled round**: set the repo variable `REVIEW_DEBUG_OUTPUT=true` (`gh variable set REVIEW_DEBUG_OUTPUT --body true`) to log the reviewer's full output, re-request one round, then delete the variable (`gh variable delete REVIEW_DEBUG_OUTPUT`). The logs are public, so leave it off otherwise.
- **A PR that edits `agent-review.yml` can't be agent-reviewed**: that's the same check. Instead, a separate agent (not the author) runs `/code-review` locally and posts its findings on the PR; the author answers them as in [Author agent](#author-agent). That local review counts as the different-agent review in [Merging](#merging).

To list the threads, with each thread's `id` and each comment's `databaseId`:

```sh
gh api graphql -F owner=adamTrz -F name=agentflows -F pr=<n> -f query='
  query($owner: String!, $name: String!, $pr: Int!) {
    repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
      reviewThreads(first: 100) { nodes {
        id isResolved path line
        comments(first: 50) { nodes { databaseId author { login } body } }
      } }
    } }
  }' --jq '.data.repository.pullRequest.reviewThreads.nodes'
```

To reply to a thread, then resolve it:

```sh
gh api repos/adamTrz/agentflows/pulls/<n>/comments/<first comment databaseId>/replies -f body='Fixed in <sha>: ...'
gh api graphql -F id=<thread id> -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }'
```

### Orchestrator

On `agent-reviewed`, run the thread query above. Swap the label to `agent-ready-to-merge` only when every thread is resolved and has a reply after the review comment: `gh pr edit <n> --remove-label agent-reviewed --add-label agent-ready-to-merge`. Otherwise send the open threads back to the author. Merging is a separate check: see [Merging](#merging).

## Merging

The orchestrator may merge a PR when all of these hold. The PR's author never merges its own PR. If the agent that opened the PR is also the only orchestrator, nobody may merge it: leave it for Adam.

- It is not the release-please PR. Adam merges that one, and no agent does: merging it publishes to npm, which can't be undone.
- An agent opened it. Every PR here is opened as `adamTrz`, so the PR author can't tell; either signal counts:
  - a commit carries a `Co-Authored-By:` trailer naming a model: `gh pr view <n> --json commits --jq '[.commits[].messageBody | scan("(?im)^Co-Authored-By: .*(Claude|Copilot|GPT|noreply@anthropic\\.com)")] | length'` prints more than 0;
  - the PR body contains the `🤖 Generated with` footer: `gh pr view <n> --json body --jq '.body | test("🤖 Generated with")'` prints `true`.

  Neither signal: don't merge it as an agent PR; comment why and leave it for Adam.
- A different agent reviewed it: the CI review, or for a PR that edits `agent-review.yml`, the local review in [Limits](#limits).
- The author fixed or answered every review comment.

Labels are advisory: anyone with write access can set `agent-ready-to-merge`, and the workflow never sets it. Before merging, check each condition yourself: the PR's author, the review that ran, and every thread with the thread query in [Agent review](#agent-review). Then squash merge: `gh pr merge <n> --squash`.

## Machine safety

Agents share Adam's machine, so one agent's load slows or breaks every other agent's runs and tests.

- No CPU stress or busy-loop tests.
- If load is truly needed, cap it at half the CPU cores (`sysctl -n hw.ncpu` on macOS, `nproc` on Linux), wrap it in `timeout` (from coreutils; `gtimeout` on some macOS setups), and `trap` cleanup so nothing keeps running after an exit or a kill.
- One test run at a time on Adam's machine: this covers an agent's own `npm run verify` and test suites, and flow runs whose steps run tests (such as `implement-chain`'s `verify`). There's no lock yet, so this is intent: the orchestrator tracks the tickets and runs it started (it holds their run ids) and starts one test-running ticket or flow run at a time.

## Flow runs and repo writes

Flows, meaning runs started by agentflows, write only to the playground repo; the rule and its limits are in [v2 decision 13](../v2/agent-agnostic/decisions.md#13-writes-to-external-systems-during-tests). It doesn't restrict agents working a ticket through this pipeline: they push branches and open PRs on `adamTrz/agentflows` as usual.

## Scoping a PR

- Several small related tickets can share a PR while it stays scoped and quick to review.
- Stacked PRs are fine: branch from the PR below.

## When unsure

Ask the orchestrator, or Adam when there is none, and wait for the answer. This covers scope and which tickets share a PR.
