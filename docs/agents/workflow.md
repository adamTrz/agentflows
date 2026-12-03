# Ticket-to-PR workflow

Every change reaches `main` through this pipeline, in order:

1. **Tickets**: `/to-tickets` breaks the work into tickets and publishes them as GitHub issues with native blocking links. Done when every ticket is an issue and every blocking edge is linked.
2. **Implement**: `/implement` works the unblocked tickets. Done when they are committed to the branch and `npm run verify` passes.
3. **Review**: `/code-review` against the branch's base, unless `/implement` already ran it on the same diff. Done when every finding is fixed and committed, or noted in the PR body with the reason it was left.
4. **PR body**: `/pr` writes the body (Summary / Evidence / Merge Danger). Every PR body goes through `/pr`, including follow-ups and one-line fixes. After the `/pr` body, add `Closes #<n>` for each ticket the PR delivers, and `Stacked on #<n>` when it is stacked.
5. **Open the PR** with that body and a conventional-commit title (`feat: ...`, `fix(cli): ...`, `docs: ...`). PRs are squash merged, so the title becomes the commit subject on `main` that release-please reads; the `pr-title` CI job checks it.

If a skill is user-invoked only, read its `SKILL.md` and follow its steps.

## Scoping a PR

- Several small related tickets can share a PR while it stays scoped and quick to review.
- Stacked PRs are fine: branch from the PR below.

## When unsure

Ask the parent agent, or the user when there is none, and wait for the answer. This covers scope and which tickets share a PR.
