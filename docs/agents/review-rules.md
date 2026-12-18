# Agent review rules

The CI reviewer (`.github/workflows/agent-review.yml`) reads this file from the default branch (`main`) at the start of each round, so neither a PR nor a PR it is stacked on can change the rules its review uses. The workflow tells the reviewer two things about the round: whether it is **docs-only** and whether it is **incremental**. A [local review](merging.md#local-review) follows the same rules: its delegate decides docs-only and incremental the same way, and sets no label. CI rounds run only during a [Sentinel outage](orchestrator.md#sentinel-outage). Every finding is either **blocking** or a **note**.

- **Blocking**: posted as an inline comment (or in the summary when it has no line it may go on) and counted in `findings`. In a CI round, any blocking finding sets `agent-changes-requested`, or `ready-for-human` on the last round.
- **Note**: a summary-only line under `### Notes`, counted in `notes`. Notes never get an inline comment and never block: a CI round with only notes sets `agent-reviewed`.

## Kinds of finding

- **Spec · wrong** or **Spec · missing**: the PR contradicts the issue, or leaves out something it asks for.
- **Standards · hard violation**: something that is false or breaks a written rule, not a matter of taste:
  - a false claim: a command, path, flag, label, file or behaviour that doesn't exist or doesn't work as stated;
  - a contradicted rule: text or code that goes against AGENTS.md, `docs/agents/*.md` or an ADR;
  - a wrong status: a checkbox, `Closes`, "done", "Confirmed" or a status line that the diff, tests or linked evidence don't back.

  In code, bugs and broken behaviour count here too.
- **Standards · judgement call**: wording, tone, structure, naming, how much detail, which example to use. A reasonable author could disagree.

## Docs-only rounds

A round is docs-only when every file the PR changes ends in `.md`, and none of them is `AGENTS.md` or under `docs/agents/`. Those files steer agents and reviews, so a PR touching them gets a full review.

- Spec · wrong, Spec · missing and Standards · hard violation are blocking.
- Every judgement call is a note.

A real false claim in a docs PR is still blocking: docs mode only moves judgement calls out of the way.

## Code rounds

Every finding is blocking, judgement calls included.

## Incremental rounds

From round 2 on, the workflow marks the round incremental. The skill's fixed point is then the SHA the last round reviewed, so it sees only the commits since then. `.agent-review/diff.patch` holds that diff, and `.agent-review/changed-lines.txt` lists the `path:start-end` ranges those commits added or changed. The reviewer sees only that diff and applies these rules to its findings before returning them.

- Post inline comments only on lines in `changed-lines.txt`.
- Read the existing threads in `.agent-review/threads.json`. When a reply or a fix doesn't hold, raise it again as a new inline comment on that thread's line, even when the line is unchanged, and start the comment with `Re: thread on <path>:<line>`. If the thread has no line any more, put it in the summary.
- Raise no new judgement calls on unchanged lines.
- A new hard violation or Spec finding on an unchanged line counts only when this round's commits caused it, for example a fix that now contradicts an unchanged line. It goes in the summary as blocking. Otherwise leave it: round 1 already had its chance.
- Before reporting **Spec · missing**, check the whole PR (`git diff origin/<base>...HEAD`). Work done before the last round isn't missing.

When the last reviewed SHA is no longer an ancestor of HEAD (a rebase or force-push), or a merge came in since (such as merging the base branch in), the workflow falls back to the base branch as the fixed point and the round is not incremental. The usual rules apply.
