# The runner allows its own `submit_output` without asking

Status: accepted. Adam, 2026-12-09: "yes I think option number one makes most of the sense here" (chat with the Chief of staff, on #273's four options; recorded at https://github.com/adamTrz/agentflows/issues/273#issuecomment-7557382742).
Replaces: D22.
Sources: Copilot's `agentInfo.name` is `"Copilot"`, checked live with `copilot --acp` 1.0.128 by a review delegate of the Chief of staff thread on 2026-12-17 ([review on #543](https://github.com/adamTrz/agentflows/pull/543#pullrequestreview-6392300254)).

On every runtime mode, `approval-required` included, the runner itself allows an agent's request to run the runner's own MCP tool, `submit_output`, and logs it as answered by agentflows. Every other request still goes to the step's policy. This looks like a hole in ADR-0006, and isn't one. Codex in read-only mode asks before every MCP tool, so each Codex step stopped for a person to approve handing back its own result, and that tool only records the step's result. Adam: "flows should be as more as automatic as it's possible". The runner allows the request only when it matches a call that codex-acp announced earlier in the same turn, to the `agentflows` server the runner started for that session (SPEC 6).

The GitHub Copilot agent asks before every MCP tool too, in its own request shape, so the runner also allows Copilot's request, from an agent that said at `initialize` that it is Copilot, when it matches a call announced earlier in the same turn as `agentflows-<tool>`, of kind `other`, whose input holds every field the step's result requires and only its fields (#524). Adam, 2026-12-17, on auto-allowing the runner's own tool for Copilot: "let's fix that and ship it" (chat with the Chief of staff).

**Considered options**
- Another Codex mode for `approval-required`, leaving it as is and documenting it, or configuring Codex to trust the server.

**Consequences**
- The runner trusts codex-acp to report which server a call goes to. If codex-acp changes its request shape, the match fails and the request asks again.
- Copilot names the server only in the announced call's title, which the model can write for some tools (a shell call's description). So the match also needs kind `other` and input of exactly the step's result fields. As with Codex, the runner trusts Copilot's report of the server: an MCP server the project's own config also names `agentflows` would pass as ours. If Copilot changes its shape, the request asks again.
