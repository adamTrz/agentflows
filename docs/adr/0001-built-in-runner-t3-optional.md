# The built-in runner by default, as its own process; T3's engine when configured

Status: accepted. Answered by Adam on 2026-12-02: "all as recommended" ([v2 decision log](https://github.com/adamTrz/agentflows/blob/1da44fb6a667d2d9847cb5dd50cf77592d6ad86a/docs/v2/agent-agnostic/decisions.md), decisions 1 and 3).
Replaces: D2, v2 1, v2 3.

A flow compiles to one self-contained workflow file that runs on the built-in Flows runner or, when `AGENTFLOWS_T3_CLI` is set, on T3 Code's Workflows engine; the Start dialog has a per-run engine switch and each run is tagged with its engine. The runner is a separate detached process per run that owns `runs/<id>/lock`, and the server only watches the runs folder, so restarting the server kills neither a run nor its agents.

Flows started as T3-only (D2): T3 had no plugin API but already shipped a durable engine with agent threads, `ask`, `invoke`, journaling and replay, so building on it kept our part to a graph walker. v2 made T3 optional so Flows works without it, and kept T3 as the default where it is configured so that setup, including answers from T3's Workflows page and phone, keeps working.

**Considered options**
- Forking T3 (a fast-moving 15k-line engine to track), a separate engine driving T3 threads over MCP, or Claude Code's Workflow tool (Claude-only, not durable).
- Running the runner inside the server (every restart becomes a crash resume that may redo half an agent turn), or one daemon for all runs (one crash stops every run).
- Always the runner (drops T3's features), or always T3 when present (leaves the runner untested on real work).
