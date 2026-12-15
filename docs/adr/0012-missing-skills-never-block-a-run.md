# Flows declare skills; a missing skill never blocks a run

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision). Earlier: "Yes, let's do this", second-hand on #45 (2026-12-07), on users who decline the skills or can't install them.
Replaces: D24.

A flow or agent node lists the skills its prompts rely on. `check` and the Start dialog note each step whose agent lacks one, but a missing skill never blocks a run: every prompt still says what to do without its skill. `init` and `doctor` offer marketplace installs and run them only on a `y`, and a no is remembered per agent. agentflows ships no copies of skills. Users who decline, or whose company forbids plugins, still run every flow. Marketplace installs keep users on upstream updates.

**Considered options**
- Shipping pinned copies of the skills in the package: they would need syncing with upstream and its licence.
