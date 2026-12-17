# Agents get an environment allowlist; command steps keep the whole environment

Status: accepted.
- Adam, 2026-12-08: "yes, agree" (Chief of staff chat, replying to PR #188's two questions; relayed at https://github.com/adamTrz/agentflows/pull/188#issuecomment-7521950183).
- The amendment for `AZURE_DEVOPS_EXT_PAT` (#521): Agreed by Adam on 2026-12-17: "as for the ADR08 addition AI agree with you" (dictated; chief of staff's thread, answering whether ADR-0008 gets an amendment line).

Replaces: D16.

Agents the runner starts get only an allowlist of the server's environment, plus their own `agents.json` `env`, which wins. `src/runner/agent-env.ts` holds the list, each name with its reason. `command` nodes keep the whole environment. A prompt-injected agent can use whatever is in its environment (security audit F1), so tokens and keys stay out unless `agents.json` names them. Command steps are written by the flow author, and commands such as `gh`, `git push` and `npm` need the user's tokens, so an allowlist there would break the shipped flows. Quoting values with `|sh` (F4) is what guards a command against agent output.

**Amendment (#521): one exception for command steps.** The runner drops `AZURE_DEVOPS_EXT_PAT` from a run unless its `project` input names an Azure Boards project, and it fails safe: no `project` input or an unreadable `project.json` drops it too. Every other name still reaches command steps.

**Considered options**
- #128's four-name list alone: agents couldn't sign in or run their shell tool.
- The same allowlist for command steps, or an allowlist plus names per flow.
