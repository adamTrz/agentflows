# Ticket-to-PR workflow

Every change reaches `main` through this pipeline, in order. Each step's rules are in its own file: read a step's file when you reach that step, not before.

1. **Tickets**: [tickets.md](tickets.md)
2. **Implement**: [tickets.md](tickets.md)
3. **Review**: [pr.md](pr.md)
4. **PR body**, with the Door line: [pr.md](pr.md); screenshots for a UI or user-facing docs PR: [pr-screenshots.md](pr-screenshots.md)
5. **Open the PR**, scoping and stacking: [pr.md](pr.md)
6. **Agent review**, Apex Sentinel then a local review: [pr-reviews.md](pr-reviews.md); CI review rounds, only during a Sentinel outage: [ci-review-limits.md](ci-review-limits.md)
7. **Merge**, one-way doors and local reviews: [merging.md](merging.md)

The orchestrator, which hands out tickets, tracks agent PRs and merges them, reads [orchestrator.md](orchestrator.md). Issue triage and sampled merges are there too.

Where the old sections of this file went: Agent review, Author agent → [pr-reviews.md](pr-reviews.md); Limits → [ci-review-limits.md](ci-review-limits.md); Orchestrator, Issue triage → [orchestrator.md](orchestrator.md); Merging, One-way doors, Local review → [merging.md](merging.md); Scoping a PR → [pr.md](pr.md); Machine safety, Flow runs and repo writes, When unsure → [AGENTS.md](../../AGENTS.md).
