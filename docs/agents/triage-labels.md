# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

On a PR, `ready-for-human` also means the PR opens a one-way door that Adam merges, or a reviewer's cap ran out and the PR needs Adam. See [Agent review](pr-reviews.md#agent-review) and [One-way doors](merging.md#one-way-doors).

The [issue-triage bot](orchestrator.md#issue-triage) adds `needs-triage` to an outsider's issue, plus `needs-info`, `duplicate` and one of `bug`, `enhancement`, `question` or `documentation` when they fit. Its comment is a draft for Adam. Only Adam applies `ready-for-agent`, `ready-for-human` and `wontfix`. No bot or agent applies them to an issue.

`needs-repro` is Adam's too: adding it to a triaged issue runs the triage agent's repro script in a sandbox ([Sandboxed repro](orchestrator.md#issue-triage)). No workflow creates it; it was created by hand on 2026-12-10. A new copy of the repo needs it created once: `gh label create needs-repro --color FBCA04 --description "Run the triage agent's repro script in a sandbox"`.

`reproduced` is the repro job's: it adds it when the sandboxed repro script reproduces the bug, and adds `needs-info` when it doesn't (#347). No workflow creates it either. A repo needs it created once: `gh label create reproduced --color 0E8A16 --description "The sandboxed repro script reproduced the bug"`.

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the right-hand column to match whatever vocabulary you actually use.
