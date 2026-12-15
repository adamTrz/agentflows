# The runner allows its own `submit_output` without asking

Status: accepted. Adam, 2026-12-09: "yes I think option number one makes most of the sense here" (chat with the Chief of staff, on #273's four options; recorded at https://github.com/adamTrz/agentflows/issues/273#issuecomment-7557382742).
Replaces: D22.

On every runtime mode, `approval-required` included, the runner itself allows an agent's request to run the runner's own MCP tool, `submit_output`, and logs it as answered by agentflows. Every other request still goes to the step's policy. This looks like a hole in ADR-0006, and isn't one. Codex in read-only mode asks before every MCP tool, so each Codex step stopped for a person to approve handing back its own result, and that tool only records the step's result. Adam: "flows should be as more as automatic as it's possible". The runner allows the request only when it matches a call that codex-acp announced earlier in the same turn, to the `agentflows` server the runner started for that session (SPEC 6).

**Considered options**
- Another Codex mode for `approval-required`, leaving it as is and documenting it, or configuring Codex to trust the server.

**Consequences**
- The runner trusts codex-acp to report which server a call goes to. If codex-acp changes its request shape, the match fails and the request asks again.
