# Problem reports are issues the person checks and submits

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision). The design was set in a grilling session with Adam on 2026-12-11 (#340). On names (#357), Adam, 2026-12-11: "Maybe let's pin the user that they should be responsible to do that", then "Yes, close it".
Replaces: D26.

agentflows helps people report its own problems, and those of the flows it ships, only by opening GitHub's new-issue page on adamTrz/agentflows, pre-filled and scrubbed, for the person to check and submit. agentflows holds no GitHub token, files nothing by itself and has no telemetry. Scrubbing lowers the chance of leaking a path or key but can't promise there's no private text, so the person reads the report first and is told so. A project or repo name in other spellings is theirs to check. SPEC 7.2 has the design.

**Considered options**
- Posting the issue from agentflows: a token to hold, and nothing for the person to check before it goes.
- Telemetry.
- A support repo per flow: parked until flows can be shared.
- Chasing every spelling of a project or repo name (#357).

**Consequences**
- The form's field ids are a contract with the link builder: change `.github/ISSUE_TEMPLATE/bug-report.yml` and SPEC 7.2 together.
