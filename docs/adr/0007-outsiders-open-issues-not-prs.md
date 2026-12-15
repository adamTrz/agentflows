# Outsiders open issues, not PRs; Adam's label hands them on

Status: accepted.
- Adam, 2026-12-08: "Collaborators only now (Recommended)", "GitHub Actions (Recommended)", "Yes, after playground (Recommended)" (T3 question dialog, outside-contributor intake thread).
- Sandboxed repro: Adam, 2026-12-10: "let's go with your recommendations for those two" (chat with the chief of staff, on #223).

Replaces: D15 (the boundary). How triage runs is in `docs/agents/orchestrator.md`, Issue triage.

Pull requests are limited to collaborators. Outsiders contribute through issues, and Adam and his agents write the code. An outsider's issue reaches an implementing agent only when Adam adds `ready-for-agent`, and that agent reads the ticket through the trusted read: maintainer text as written, outsider text fenced as a report. Any GitHub user can already steer agents through issue text and forge the signals the merge gate reads, so the fewer outsider paths there are, the less there is to defend. Outsider text is handled only on throwaway Actions runners, away from Adam's logins; a repro script runs there under `docker run --network none`, with no secrets.

**Considered options**
- Fork PRs reviewed by agents (parked: as built, the review would leak the key), an automatic hand-off without Adam's label (parked), and a sandboxed agent such as Vercel Sandbox (parked).
- Full design and threat model: `docs/research/external-contributions.md`.
