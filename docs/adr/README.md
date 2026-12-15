# Architecture decision records

One decision per file, `NNNN-slug.md`, numbered in the order of the old entries they replace: by their first D number, then the two v2-only entries (v2 11, v2 13). A new ADR takes the next number. The file names are the index: `ls docs/adr`, then open only the ADRs that touch your work.

## What gets an ADR

An ADR records a decision that is all three of these:

- **hard to reverse**: changing your mind later costs something real;
- **surprising without context**: a reader would wonder why, or "fix" it;
- **the result of a real trade-off**: there were genuine alternatives.

Anything else goes where its reader already looks: designed behaviour in [SPEC.md](../../SPEC.md), how this repo is worked in [docs/agents/](../agents/), implementation detail in a code comment or the test docs. Drop it once it's superseded.

## Format

```md
# <Short title of the decision>

Status: <see below>
Replaces: <old entry numbers, if any>

<1-3 sentences, or a short paragraph: the context, what was decided, and why.>
```

Add **Considered options** only when the rejected alternatives are worth remembering, and **Consequences** only when an effect downstream isn't obvious.

## Status and approval

Only Adam's own words approve a decision.

- `Status: accepted.` followed by Adam's exact quoted words, their date and where he wrote them, or a link to them. An agent may write it only when it quotes his words given in reply to a question that named this decision.
- `Status: superseded by ADR-NNNN.` when a later ADR replaces it. The later ADR says what it replaces.
- A decision Adam hasn't approved isn't an ADR yet. Put it to him, and write the ADR once he answers.

Running a check isn't approval. Evidence from a live check goes in a `Sources:` line, as "Checked live by <who ran it> on <date> (<link to the results>)", never in the status line. Write "by Adam" only when the linked results say he ran it; otherwise name the thread that did. Adam approved this rule on 2026-12-07 in the Chief of staff chat ("ok"; recorded on PR #161).

A PR that adds, changes or supersedes an ADR is a one-way door: Adam merges it (`docs/agents/merging.md`, One-way doors).

## Old decision numbers

Before these ADRs, decisions lived in `DECISIONS.md` (D1 to D28) and `docs/v2/agent-agnostic/decisions.md` (v2 1 to 14). Commits, PRs and research notes still cite those numbers. Both files are kept as they were at [b708c60](https://github.com/adamTrz/agentflows/blob/b708c602788d733dea91e8e282a4552c819ce05c/DECISIONS.md) ([v2 log](https://github.com/adamTrz/agentflows/blob/b708c602788d733dea91e8e282a4552c819ce05c/docs/v2/agent-agnostic/decisions.md)).

| Old | Now |
|---|---|
| D1 fixture repo baseline commit | `docs/v2/agent-agnostic/testing.md` section 2, `scripts/make-sample-repo.sh` |
| D2 compile to T3 | [ADR-0001](0001-built-in-runner-t3-optional.md) |
| D3 graph walker | [ADR-0002](0002-one-graph-walker-in-each-generated-file.md) |
| D4 simulator | [ADR-0003](0003-simulator-runs-the-generated-file.md) |
| D5 block set | [ADR-0004](0004-block-set.md) |
| D6 isolated T3 home | `scripts/serve-isolated.sh`, SPEC 9 |
| D7 claim checks on another model | SPEC 12, question 3 |
| D8 implement chain never pushes | [ADR-0005](0005-shipped-flows-never-push-except-babysit-ci.md) |
| D9 canvas answers through `t3 workflow signal` | SPEC 9 |
| D10 live-run fencing | [ADR-0015](0015-flows-write-only-to-the-playground.md), SPEC 10 |
| D11 playground seed script | `docs/v2/agent-agnostic/testing.md` section 2.1, `scripts/seed-playground.ts` |
| D12 CI agent review | `docs/agents/pr-reviews.md`, Agent review; the header of `.github/workflows/agent-review.yml` |
| D13 Copilot canvas extension | SPEC 7.4 |
| D14 agent steps ask first | [ADR-0006](0006-agent-steps-ask-before-they-act.md) |
| D15 outsiders open issues | [ADR-0007](0007-outsiders-open-issues-not-prs.md); triage in `docs/agents/orchestrator.md`, Issue triage |
| D16 environment allowlist | [ADR-0008](0008-agent-environment-allowlist.md) |
| D17 `.env` opt-in | [ADR-0009](0009-env-files-copied-only-on-opt-in.md) |
| D18 | none: renumbered D25 |
| D19 `agent.try` on T3 | SPEC 3.1, Retries |
| D20 project trust | [ADR-0010](0010-project-flows-ask-for-trust.md) |
| D21 Sentinel first | `docs/agents/pr-reviews.md`, Agent review, and `docs/agents/merging.md`, One-way doors |
| D22 runner allows `submit_output` | [ADR-0011](0011-runner-allows-its-own-submit-output.md) |
| D23 continue in another app | SPEC 7.1 |
| D24 skills never block | [ADR-0012](0012-missing-skills-never-block-a-run.md) |
| D25 babysit-ci pushes | [ADR-0005](0005-shipped-flows-never-push-except-babysit-ci.md) |
| D26 report a problem | [ADR-0013](0013-problem-reports-are-issues-the-person-submits.md) |
| D27 hand off into a flow | SPEC 7.3 |
| D28 Node 24 or newer | README, Quick start and Run it from a checkout; `docs/v2/agent-agnostic/testing.md` section 4; the comment on `sqliteModule` in `src/runs/t3-db.ts` |
| v2 1 where the runner runs | [ADR-0001](0001-built-in-runner-t3-optional.md) |
| v2 2 command cancel and timeouts | SPEC 6, Commands |
| v2 3 engine when T3 is present | [ADR-0001](0001-built-in-runner-t3-optional.md) |
| v2 4 shipping claude-agent-acp | SPEC 6, Agents |
| v2 5 permission policy | [ADR-0006](0006-agent-steps-ask-before-they-act.md) |
| v2 6 model substitutions | SPEC 6, Choosing an agent |
| v2 7 a result after cancel | SPEC 6, Limits and Resume and cancel |
| v2 8 agent timeout and concurrency | SPEC 6, Limits |
| v2 9 skill readiness note | SPEC 4, Models (`skill_missing`) |
| v2 10 cost display | `docs/guide/running.md`, Usage |
| v2 11 where flows live | [ADR-0014](0014-where-flows-live.md) |
| v2 12 test repos | `docs/v2/agent-agnostic/testing.md` section 2 |
| v2 13 writes only to the playground | [ADR-0015](0015-flows-write-only-to-the-playground.md) |
| v2 14 agents in the test matrix | `docs/v2/agent-agnostic/testing.md` sections 3 and 6 |
