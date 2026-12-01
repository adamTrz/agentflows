# Ticket-to-PR workflow

Every change reaches `main` through this pipeline, in order:

1. **Tickets**: `/to-tickets` breaks the work into tickets and publishes them as GitHub issues with native blocking links (see `issue-tracker.md`). Done when every ticket is an issue and every blocking edge is linked.
2. **Implement**: `/implement` works the frontier tickets and commits to the branch.
3. **Review**: `/code-review` against the branch's base, unless `/implement` already ran it on the same diff. Fix what's real before moving on.
4. **PR body**: `/pr` writes the body (Summary / Evidence / Merge Danger). Every PR body comes from `/pr`, including follow-ups and one-line fixes.
5. **Open the PR**: the body lists `Closes #<n>` for each ticket it delivers.

## Scoping a PR

- One ticket per PR by default. Several small related tickets can share a PR while it stays scoped and quick to review.
- Stacked PRs are fine: branch from the PR below and end the body with `Stacked on #<n>`.

## When unsure

Ask the parent agent, or the user when there is none, and wait for the answer. This covers scope, which tickets share a PR, and whether a step applies.
