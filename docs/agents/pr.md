# Opening a PR

Read this when you open a PR: steps 3–5 of the [pipeline](workflow.md). Once it is open, read [pr-reviews.md](pr-reviews.md).

3. **Review**: `/code-review` against the branch's base, unless `/implement` already ran it on the same diff. Done when every finding is fixed and committed, or noted in the PR body with the reason it was left.
4. **PR body**: `/pr` writes the body (Summary / Evidence / Merge Danger). Every PR body goes through `/pr`, including follow-ups and one-line fixes. Each Evidence claim names the test or the command output that backs it (the test's name, or the command and the lines it printed); a claim nothing backs comes out. A checklist row marked skipped says why. After the `/pr` body, add `Closes #<n>` for each ticket whose acceptance boxes the PR meets, every one of them. For a ticket it meets only in part, add `Refs #<n>` instead and list the boxes still open. Add `Stacked on #<n>` when it is stacked.
   - **Screenshots for visual changes**: a PR that changes what the web app looks like adds before and after screenshots to its Evidence. This is the one case where a UI check takes `preview_snapshot` with `includeImage`.
     - **Take them:** run `node src/cli.ts serve --root <throwaway folder>` once on `main` and once on the branch. Use sim runs only, the same window size and the same data. Crop each shot to the app window.
     - **Link them:** commit them under `.pr-screenshots/<branch>/` on the branch, after its last rebase. Link them by that commit's SHA: `https://raw.githubusercontent.com/adamTrz/agentflows/<sha>/.pr-screenshots/<branch>/before.png`.
     - **Remove them:** delete the folder in the very next commit, before review, so the reviewed head and the squash-merge leave them out of `main`.
     - **After a rebase:** a rebase changes that commit's SHA, so after one, add the shots again and update the links.
     - **Check them:** look at every image before you push it. A pushed screenshot is public and can't be taken back. It must show no serve API token, machine paths or emails.
5. **Open the PR** with that body and a conventional-commit title (`feat: ...`, `fix(cli): ...`, `docs: ...`); PRs are squash merged, so the PR title becomes the one commit subject on `main` that release-please reads; the `pr-title` CI job checks it. End each agent commit with a `Co-Authored-By:` trailer naming the model; [Merging](merging.md) reads it. Open the PR ready for review, not as a draft: Sentinel starts on it by itself.

**The Door line**: a PR that touches a path in the [One-way doors](merging.md#one-way-doors) table goes to Adam. A change elsewhere can still open a door. The author says so in the PR body's Merge Danger section, with `**Door:** one-way` and which door. Keep the Door line to the verdict alone: `**Door:** two-way`, or `**Door:** one-way: <the door>`. Put the reasoning on the lines below it. The check reads only the first word after `**Door:**`.

## Scoping a PR

- Several small related tickets can share a PR while it stays scoped and quick to review.
- Stacked PRs are fine: branch from the PR below.
