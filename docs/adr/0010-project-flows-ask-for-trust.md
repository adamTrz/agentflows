# Project flows ask for trust before they run

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision). Earlier, on 2026-12-09, he chose the recommended option for all nine choices in PR #279's body, and agreed to list `auto` and `auto-accept-edits` steps too (#290), in chat with the chief of staff.
Replaces: D20.

A cloned repo's `.agentflows/flows` can carry command steps that run as the user as soon as a flow starts. So a start, install or `compile --out` that uses a project flow, or a subflow it reaches, waits until the user has seen what the project's flow and sim files run and has trusted them as they are now. Trust covers the whole project, as one sha256 per file in `config.json` under `trustedProjects`, and any new or changed file asks again. The list shows command steps and agent steps whose mode approves requests by itself. The CLI asks `y/N`; `--trust` answers yes, and with no terminal or with `CI` set it stops. The server refuses with a 409 that carries the list. Built-in and personal flows never ask. SPEC 11 has the details.

**Consequences**
- The `trustedProjects` key and the `--trust` flag are public shapes that users and scripts build on.
