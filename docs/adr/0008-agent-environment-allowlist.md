# Agents get an environment allowlist; command steps keep the whole environment

Status: accepted. Adam, 2026-12-08: "yes, agree" (Chief of staff chat, replying to PR #188's two questions; relayed at https://github.com/adamTrz/agentflows/pull/188#issuecomment-7521950183).
Replaces: D16.

Agents the runner starts get only an allowlist of the server's environment, plus their own `agents.json` `env`, which wins. `src/runner/agent-env.ts` holds the list, each name with its reason. `command` nodes keep the whole environment. A prompt-injected agent can use whatever is in its environment (security audit F1), so tokens and keys stay out unless `agents.json` names them. Command steps are written by the flow author, and commands such as `gh`, `git push` and `npm` need the user's tokens, so an allowlist there would break the shipped flows. Quoting values with `|sh` (F4) is what guards a command against agent output.

**Considered options**
- #128's four-name list alone: agents couldn't sign in or run their shell tool.
- The same allowlist for command steps, or an allowlist plus names per flow.
