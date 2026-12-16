# Ticket-to-PR workflow

Every change reaches `main` through this pipeline, in order. Each step's rules are in its own file: read a step's file when you reach that step, not before.

1. **Tickets**: [tickets.md](tickets.md)
2. **Implement**: [tickets.md](tickets.md)
3. **Review**: [pr.md](pr.md)
4. **PR body**, with the Door line: [pr.md](pr.md)
5. **Open the PR**, scoping and stacking: [pr.md](pr.md)
6. **Agent review**: [pr-reviews.md](pr-reviews.md); a skipped or failed CI round: [ci-review-limits.md](ci-review-limits.md)
7. **Merge**, one-way doors and local reviews: [merging.md](merging.md)

The orchestrator, which hands out tickets, tracks agent PRs and merges them, reads [orchestrator.md](orchestrator.md). Issue triage and sampled merges are there too.

Where the old sections of this file went: Agent review, Author agent → [pr-reviews.md](pr-reviews.md); Limits → [ci-review-limits.md](ci-review-limits.md); Orchestrator, Issue triage → [orchestrator.md](orchestrator.md); Merging, One-way doors, Local review → [merging.md](merging.md); Scoping a PR → [pr.md](pr.md).

If a skill is user-invoked only, read its `SKILL.md` and follow its steps.

## Machine safety

Agents share Adam's machine, so one agent's load slows or breaks every other agent's runs and tests.

- No CPU stress or busy-loop tests.
- If load is truly needed, cap it at half the CPU cores (`sysctl -n hw.ncpu` on macOS, `nproc` on Linux), wrap it in `timeout` (from coreutils; `gtimeout` on some macOS setups), and `trap` cleanup so nothing keeps running after an exit or a kill.
- One test run at a time on Adam's machine: this covers an agent's own `npm run verify` and test suites, and flow runs whose steps run tests (such as `implement-chain`'s `verify`). There's no lock yet, so this is intent: the orchestrator tracks the tickets and runs it started (it holds their run ids) and starts one test-running ticket or flow run at a time.

## Flow runs and repo writes

Flows, meaning runs started by agentflows, write only to the playground repo; the rule and its limits are in [ADR-0015](../adr/0015-flows-write-only-to-the-playground.md). It doesn't restrict agents working a ticket through this pipeline: they push branches and open PRs on `adamTrz/agentflows` as usual.

## When unsure

Ask the orchestrator, or Adam when there is none, and wait for the answer. This covers scope and which tickets share a PR.
