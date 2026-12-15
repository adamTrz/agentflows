# Shipped flows never push; babysit-ci pushes behind an approval each round

Status: accepted.
- The rule (D8): Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision).
- The exception (D25): Adam, 2026-12-07: "Yes, I agree to both of them" (Chief of staff chat, replying to "may the babysit-ci flow push fixes after you approve each one?"). The fixed commit message: Adam, 2026-12-10: "yeah i agree" (chat with the chief of staff, on PR #281).
- What "Don't push" does: on 2026-12-10 Adam wrote "discard change and maybe waits for users input?", and the chief of staff built its reading of those words (SPEC 10). Adam chose option A on 2026-12-15, in chat with the chief of staff: "ok agree" (replying to "If you pick A, I'll update ADR-0005 in #452 to record your answer before you merge it."). Option A keeps it as built: Don't push discards the change, then asks Try again (with a required note for the fix step, counting as a round) or Stop (ends Not pushed).

Replaces: D8, D25.

No shipped flow commits, pushes or opens a PR, except `babysit-ci`. The implement chain ends at the Human step "Approve commit, push and PR?". `babysit-ci` may commit and push a CI fix, but only behind its own "Push this fix?" Human step, which shows the staged diff, on every round. A command step then checks the change is still the one approved, and the push goes only to the PR's own branch, never with `--force`. Adam wants each commit, push and PR approved, not a standing permission. A red CI run is many small, checkable rounds, so that one flow gets an approved push per round rather than none.

**Consequences**
- `babysit-ci`'s Push is the second shipped `full-access` step (ADR-0006). Its brief carries no text from the PR, the diff or the logs, and `test/t3-golden.test.ts` checks that no path to it skips the approval.
