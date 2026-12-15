# The block set

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision). The loop wording "or a human step": Adam, 2026-12-15: "ok agree" (chat with the chief of staff, replying to "I change ADR-0004 to 'bounded by a `condition` that counts visits, or a human step'").
Replaces: D5.

Flows have seven node kinds: `agent`, `human`, `command`, `condition`, `join`, `subflow` and `end`. Parallel is one exit wired to several nodes, and a loop is a wire back to an earlier node, bounded by a `condition` that counts visits, or a human step. Human steps take any list of choices; approval is the two-choice case. `command` picks `pass` or `fail` by exit code, which makes verification deterministic. It is the smallest set that covers agents, human decisions, parallel work with joins, correction loops, subflows and named endings.

**Considered options**
- A `wait` or `continuation` node: left out, since an agent node can continue another node's thread with `continueThreadOf`.

**Consequences**
- The flow format is a one-way door: user flow files build on these kinds.
