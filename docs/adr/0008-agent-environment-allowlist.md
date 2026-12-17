# Agents get an environment allowlist; command steps keep the whole environment

Status: accepted.
- Adam, 2026-12-08: "yes, agree" (Chief of staff chat, replying to PR #188's two questions; relayed at https://github.com/adamTrz/agentflows/pull/188#issuecomment-7521950183).
- The amendment for `AZURE_DEVOPS_EXT_PAT` (#521): Agreed by Adam on 2026-12-17: "as for the ADR08 addition AI agree with you" (dictated; in the chief of staff's T3 thread (mcp:2763454b-0002-4044-829f-0c372b5bf4c2), answering whether ADR-0008 gets an amendment line).

Replaces: D16.

Agents the runner starts get only an allowlist of the server's environment, plus their own `agents.json` `env`, which wins. `src/runner/agent-env.ts` holds the list, each name with its reason. `command` nodes keep the whole environment. A prompt-injected agent can use whatever is in its environment (security audit F1), so tokens and keys stay out unless `agents.json` names them. Command steps are written by the flow author, and commands such as `gh`, `git push` and `npm` need the user's tokens, so an allowlist there would break the shipped flows. Quoting values with `|sh` (F4) is what guards a command against agent output.

**Amendment (#521): one exception for command steps.** The runner keeps `AZURE_DEVOPS_EXT_PAT` for a run only when the run's `project` input is an absolute path to a project whose `tickets.kind` is `azure`, and drops it otherwise, including when there is no `project` input or its `project.json` can't be read. Every other name still reaches command steps.

**Considered options**
- #128's four-name list alone: agents couldn't sign in or run their shell tool.
- The same allowlist for command steps, or an allowlist plus names per flow.
