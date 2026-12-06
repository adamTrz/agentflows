# Codex as the third agent: research (#113)

**Question.** Can Codex become Flows' third agent after Claude and Copilot, through the same ACP runner, and what would it take?

**Answer: yes, through the ACP adapter `@agentclientprotocol/codex-acp`, with one small runner change.** The runner has no closed list of agent kinds. An agent is any key in an `AgentConfig` record (`src/runner/agents.ts:15-30`), so Codex is mostly one new `DEFAULT_AGENTS` entry. The adapter offers everything the runner calls today: `session/resume`, config options for model, effort and mode, stdio MCP servers in `session/new`, `session/request_permission` and `session/cancel`. The one gap is in permissions. The runner sets an agent's mode only for `approval-required` (`src/runner/acp.ts:155-171`). Codex's default mode runs in a sandbox with network off and an "Auto review" model that decides approvals itself. So a `full-access` run on Codex would not get full access unless the runner also sets a mode for the other runtime modes. **Effort: M.** The code is S; most of the M is the live proof.

Sources:
- This repo at `main` (`8fa51d1`).
- `openai/codex` at tag `rust-v0.174.0` (published 2026-12-04), npm `@openai/codex@0.174.0`.
- `agentclientprotocol/codex-acp` at `c2fa0a4` (2026-12-05), npm `@agentclientprotocol/codex-acp@2.13.0` (published 2026-12-02).
- The ACP spec repo at `main` (2026-12-04): schema v1.35.0 and v2.0.0-beta.4, both 2026-11-23.
- The Codex docs. Every `developers.openai.com/codex` page now redirects to `learn.chatgpt.com/docs`. The pages show no dates, so they count as read on 2026-12-06.

Read only. Nothing was installed, built or run.

## 1. Ways to drive Codex

| Path | Exists? | Maintainer, licence | Stability | Fit for the runner |
|---|---|---|---|---|
| Native ACP in the `codex` CLI | **No.** No ACP crate in `codex-rs` at `rust-v0.174.0`, and no ACP subcommand in `codex-rs/cli/src/main.rs`. The ACP agents page sends Codex users to the adapter (`agentclientprotocol` repo, `docs/get-started/agents.mdx:38`). | n/a | n/a | n/a |
| `zed-industries/codex-acp` | **Archived.** Last push 2026-07-22. Last npm release `@zed-industries/codex-acp@0.16.0` on 2026-06-08. Its README says development moved to `agentclientprotocol/codex-acp`. | Zed, Apache-2.0 | Dead | Don't use. |
| **`agentclientprotocol/codex-acp`** | **Yes.** npm `@agentclientprotocol/codex-acp@2.13.0`, bin `codex-acp`. The ACP registry lists it as Codex's only adapter (`docs/get-started/registry.mdx:170`). | LICENSE: "Copyright 2025 JetBrains s.r.o.", Apache-2.0. npm maintainers `benbrandt` and `aguzubiaga`, who also maintained the Zed package. | Releases about weekly or faster: v2.7.0 (11-16) to v2.13.0 (12-02), plus a `-preview.N` build on every push. | **Drop-in.** Same transport as Claude and Copilot (§2). |
| `codex app-server` | Yes. JSON-RPC over stdio with `thread/start`, `thread/resume`, `turn/start` and `turn/interrupt`, plus approval requests (learn.chatgpt.com/docs/app-server). | OpenAI, Apache-2.0 | The CLI help says "[experimental]" (`codex-rs/cli/src/main.rs:177`). The protocol has no version: schemas are generated per Codex version (`codex app-server generate-ts`). | This is what the adapter wraps. Driving it directly would mean a second backend next to `acpBackend`. |
| `codex exec --json` | Yes. JSONL events, `--output-schema`, `exec resume <id>` (`codex-rs/exec/src/cli.rs`; learn.chatgpt.com/docs/non-interactive-mode). | OpenAI | Documented. Exit codes are not documented. | One process per turn, and no permission round trip to the runner. A poor fit for `approval-required`. |
| TypeScript SDK `@openai/codex-sdk@0.174.0` | Yes. It spawns `codex exec --experimental-json` (`sdk/typescript/src/exec.ts:95`). | OpenAI, Apache-2.0 | No stability statement. The docs call only the Python SDK stable. | Same limits as `exec`. |
| `codex mcp-server` | **Removed.** Not in the v0.174.0 subcommands. The SDK docs say it was removed in favour of the app-server. | n/a | n/a | n/a |

Other adapters on npm (`@brokkai/codex-acp`, `@alas-ide/codex-acp`, `@openaide/codex-acp` and more) are forks or rebrands. None is in the ACP registry.

**How the adapter works.** It is a TypeScript stdio ACP agent that starts `codex app-server` (`src/CodexCli.ts`) and turns ACP calls into app-server calls (`src/CodexAppServerClient.ts:337,670,688,696`). It depends on `@openai/codex` (`^0.174.0` in the repo's `package.json`, `^0.172.0` in the published 2.13.0), so it brings its own `codex` binary. `CODEX_PATH` points it at a different one. It serves ACP v1 and v2 (`src/AcpAgentRouter.ts`). The runner speaks v1 (`src/runner/acp.ts:261-266`).

## 2. Runner needs, mapped

"Adapter" below means `agentclientprotocol/codex-acp@c2fa0a4`.

| Need | What the runner does today | Codex through the adapter | New code? |
|---|---|---|---|
| **Start** | Spawns `command` with `env` in its own process group (`src/runner/acp.ts:187-191`). Defaults are at `src/runner/agents.ts:32-37`. | `command: ["codex-acp"]`, or `["npx","-y","@agentclientprotocol/codex-acp"]`. | Config. |
| **initialize** | protocolVersion 1, no fs or terminal capabilities (`src/runner/acp.ts:261-266`). Any fs or terminal request gets `-32601` (`:211-216`). | Serves v1 with `loadSession: true` and `sessionCapabilities.resume` (`src/CodexAcpServer.ts:942-990`). The adapter runs commands through Codex itself, not through client terminals. | None. |
| **Sessions, continued threads** | `session/resume` if offered, else `session/load` (`src/runner/acp.ts:70-77`). A continued step reuses the opener's session (`src/runner/host.ts:336-353`). | Both are offered, so the runner picks `session/resume` → app-server `thread/resume`. Threads are stored as `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<threadId>.jsonl` (`codex-rs/rollout/src/recorder.rs:1677-1680`). A cross-process writer lock (`writer_lock.rs`) stops two processes writing one thread. That matches the runner's per-session semaphore (`src/runner/host.ts:303-309`). | None. |
| **submit_output** | A per-step stdio MCP server in `session/new` `mcpServers`, named `agentflows` (`src/runner/acp.ts:268-273`, `src/runner/submit-mcp.ts`). | stdio MCP servers in `session/new` are injected as per-thread `mcp_servers` (`src/CodexAcpClient.ts:1321-1375`). **Two catches.** (1) A requested server whose name is already in the user's Codex config is **skipped** (`:1338-1349`), unless `DISABLE_MCP_CONFIG_FILTERING=true` (`:1926-1929`). (2) Codex may ask approval for MCP tool calls, depending on `default_tools_approval_mode` (learn.chatgpt.com/docs config reference). Under `approval-required` that would put a "submit_output?" question on the canvas. | Config: set `DISABLE_MCP_CONFIG_FILTERING=true` in the entry's `env`. Check the tool-approval behaviour live. |
| **Cancel, timeouts** | `session/cancel`, then `cancelGrace`, then SIGTERM and SIGKILL to the group (`src/runner/agent.ts:221-232`, `src/runner/acp.ts:247-257`). | `session/cancel` → `turn/interrupt`, then `stopReason: "cancelled"` (`src/CodexAcpServer.ts:6520`). Killing the group also kills the app-server child. | None. |
| **Permissions and modes** | Permission requests go to the step's policy (`src/runner/acp.ts:217-236`). The agent's own mode is set **only for `approval-required`** (`src/runner/acp.ts:155-171`), from `modes` in the entry (`src/runner/agents.ts:24-25`). | The adapter's `mode` config option (`MODE_CONFIG_ID = "mode"`, category `mode`, `src/AgentMode.ts:11`, `:157-165`) has four values (`:55-112`): `read-only` (asks to edit or use the network), `workspace-write` (edits the workspace freely, network off), `agent` "Auto review" (a reviewer model decides approvals, network off), and `agent-full-access` (approvals `never`, no sandbox). **The default is `agent`** (`:112`). Edits, commands and MCP approvals all come back as `session/request_permission` (`src/CodexAcpServer.ts:6440`, `src/CodexElicitationHandler.ts:344`). | **Yes, small.** See §3. |
| **Model** | The session `model` option, checked against offered values (`src/runner/acp.ts:110-121`). | `model` option, category `model` (`src/ModelConfigOption.ts:10`, `:88-99`). The adapter lists the models, so the pre-run check works, unlike Copilot (`src/runner/agents.ts:214`). | None. |
| **Effort** | The flow's `effort` maps to `reasoning_effort` (`src/runner/substitutions.ts:60`). | `reasoning_effort`, category `thought_level` (`src/ModelConfigOption.ts:11`, `:102-120`). The values come from the model (Codex lists `low` to `ultra`). | None. |
| **Usage, cost** | Tokens from `PromptResponse.usage`, cost from `usage_update.cost` (`src/runner/acp.ts:60-68`, `:209`). | `PromptResponse.usage` is filled in by `buildPromptUsage` (`src/CodexAcpServer.ts:6069`, `:6521`). Cached tokens are split out of input (`src/TokenCount.ts:28-39`). `usage_update` has `used` and `size` but **no `cost`** (`src/CodexEventHandler.ts:1434-1458`). `PromptResponse.usage` is still a Draft in the ACP spec (`schema.unstable.json`). | None. The UI shows cost "n/a", as for Copilot (decision 10, `docs/v2/agent-agnostic/decisions.md:82-88`). The wording "only Claude reports cost" (`web/src/hostText.ts:51`, `:56`; `web/src/App.tsx:508`) stays true. |
| **Transcripts** | Every `session/update` goes to `steps/<step>.jsonl` (`src/runner/host.ts:374-377`). | Standard `session/update`s. | None. Add a `codex resume <id>` line next to Claude's and Copilot's (`web/src/transcript.ts:86-95`). Whether the ACP session id is the Codex thread id is not verified. |
| **Resume after a crash** | Kill the old groups, then resume the session in a new process (`src/runner/host.ts:492-510`, `src/runner/agent.ts:108-110`). If that fails, redo the step fresh (`src/runner/host.ts:417-427`). | `session/resume` by thread id. A crashed app-server may leave its writer lock behind; the lock's crash recovery was not checked. | None expected. Needs a `kill -9` cell, as Claude and Copilot had (`docs/v2/agent-agnostic/e2e-log.md:33`, `:49`). |

## 3. The one runner change: a mode for every runtime mode

The runner's four runtime modes are `full-access`, `auto`, `auto-accept-edits` and `approval-required`. The first three approve every request (`src/model/flow.ts:129-133`). Claude and Copilot run unsandboxed and ask through ACP, so approving every request is enough. Codex is different: its sandbox decides what runs before any request reaches the runner. In the default `agent` mode:
- Network is off, so `gh` and `git push` fail or have to escalate.
- Escalations go to the Auto-review model first, not to the runner.

So `full-access` on Codex would not be full access. The fix:
- **Runner:** apply `modes[runtimeMode]` for every runtime mode, not only `approval-required`. Fail closed only for `approval-required`, as now. This touches `configure` in `src/runner/acp.ts:154-171`, and `checkRunner`'s `no_asking_mode` and `asking_mode_unoffered` checks (`src/runner/agents.ts:377-466`). It is a no-op for Claude and Copilot, which configure only `approval-required`.
- **Config:** a proposed Codex entry:

```json
"codex": { "command": ["codex-acp"], "env": { "DISABLE_MCP_CONFIG_FILTERING": "true" },
  "skills": ["~/.codex/skills", ".codex/skills", ".agents/skills"],
  "modes": { "full-access": { "option": "mode", "value": "agent-full-access" },
             "auto": { "option": "mode", "value": "agent" },
             "auto-accept-edits": { "option": "mode", "value": "workspace-write" },
             "approval-required": { "option": "mode", "value": "read-only" } } }
```

`approval-required` maps to `read-only`, not `workspace-write`, because `workspace-write` edits workspace files without asking (`src/AgentMode.ts:68-83`). `auto` maps to Auto review, which is the closest meaning but costs extra model calls; `workspace-write` is the cheaper choice. That one is Adam's call. The skill folders are not verified for Codex.

The adapter also marks each session root `trust_level = "trusted"` in the per-thread config (`src/CodexAcpClient.ts:1325`). That is the same trust the runner already gives every agent in its worktree.

## 4. Detection and readiness (#25 style)

- **Installed.** `commandProblem` already checks that the command is on PATH (`src/runner/agents.ts:273-289`). Add a Codex install hint next to Claude's (`:261`, `:287`): `npm i -g @agentclientprotocol/codex-acp`. A separate `codex` install is not needed, because the adapter brings its own.
- **Signed in.** The runner checks sign-in for no agent today. An expired login only shows as a failed probe session (`src/runner/agents.ts:232`). Codex offers two cheap checks:
  - `codex login status` exits 0 when signed in (ChatGPT, API key and others) and 1 for "Not logged in", printing to stderr (`codex-rs/cli/src/login.rs:522-587`). **It ignores the `CODEX_API_KEY` env var**, so a setup that uses only that variable reports "Not logged in".
  - The adapter's ACP `auth/status` returns `authenticated`, `unauthenticated`, `not_required` or `unknown` (adapter `docs/auth-status.md`; ACP Preview, 2026-11-20). It works over the probe session the runner already opens (`detectAgents`, `src/runner/agents.ts:291-352`), and would work for any agent that offers it.
  - Checking for `~/.codex/auth.json` is unreliable: with `cli_auth_credentials_store = keyring` the file may not exist (learn.chatgpt.com/docs/auth).
- **Recommendation:** use `auth/status` in `detectAgents` when the agent offers it, as a new `agent_signed_out` readiness issue. That is optional for Codex; the probe session already fails without it.

## 5. Config only, or new code

- **Config only:** start, sessions, resume, submit_output (with the env flag), cancel, model, effort, usage, transcripts.
- **Small runner code:** modes for every runtime mode (§3). Optionally `auth/status` (§4).
- **UI and text:**
  - Add Codex models to the hard-coded picker (`web/src/Inspector.tsx:15-21`). That list could instead come from the probe, since Codex lists its models.
  - Add the resume command (`web/src/transcript.ts:92-93`).
  - Update the help text (`src/cli.ts:47`).
  - Codex's icon is already there (`web/src/modelIcons.tsx:3-11`).
- **Docs:** decision 14 left Codex out "(it needs `codex-acp`, which is not installed)" (`docs/v2/agent-agnostic/decisions.md:114-118`). D-v2-1 already says Codex through an adapter needs only an agent-config entry (`docs/v2-agent-agnostic.md:53`). This note agrees, apart from §3.

## 6. Risks

- **Auth.** Codex signs in with ChatGPT (subscription) or an API key (billed at API rates) (learn.chatgpt.com/docs/auth).
  - On a headless machine the options are `codex login --device-auth` (beta, enabled in ChatGPT security settings), copying `auth.json`, or forwarding port 1455.
  - An admin's `forced_login_method` logs Codex out on a mismatch.
  - Plus includes the CLI. Pro has no five-hour limit. Plus and Business have five-hour limits per model, and weekly limits "may also apply" (learn.chatgpt.com/docs/pricing). **Not verified:** CLI access on Business, Enterprise, Edu, Free and Go.
  - Long parallel flows on a Plus plan could hit the five-hour limit mid-run. The adapter sorts session failures into categories, including `limit` (`src/CodexEventHandler.ts:91-123`). The step would fail with that reason, not hang.
- **Sandbox.** macOS uses Seatbelt (`sandbox-exec`); Linux uses `bwrap` plus seccomp, falling back to a bundled helper that needs unprivileged user namespaces. Network is off by default in workspace-write, and writes outside the workspace need `writable_roots`. A command node's worktree is in the workspace, but output files written elsewhere would be blocked outside `agent-full-access`. **Not verified:** the protected paths (`.git`, `.codex`).
- **`approval_policy = "untrusted"` is no longer supported.** It can stop Codex from starting (learn.chatgpt.com/docs config reference and agent-approvals-security). The runner never sets it; the adapter's modes use only `on-request` and `never`. But a user's own `config.toml` could set it.
- **Churn.**
  - The adapter releases about weekly. The app-server under it is "[experimental]" with no protocol version. Codex publishes alphas daily.
  - Pin a version, as the runner does for Claude (`claude-agent-acp` 0.113.0, `src/runner/agents.ts:261`).
  - ACP v2 (Preview since 2026-11-20) removes `session/load` and `session/set_mode`, and moves prompt completion to `state_update` (ACP `docs/protocol/v2/migration.mdx:12`, `:44`). The runner is on v1, which the adapter still serves, so this matters only when the runner moves to v2.
- **Licensing.** Codex, the SDK, the adapter and the ACP spec are all Apache-2.0. Users install the adapter themselves, as with Claude (decision 4, `docs/v2/agent-agnostic/decisions.md:33-39`), so Flows ships none of it.

## Recommendation

Add Codex as a third ACP agent through `@agentclientprotocol/codex-acp`, pinned to a tested version. Don't write an app-server or `exec` backend: the adapter already does that translation, and the ACP registry lists it as Codex's adapter. Make the mode change in §3 first. It is the only behaviour gap, and without it `full-access` flows on Codex would quietly run sandboxed with network off.

**Effort: M.** The code is S: one runner function, one config entry, a few UI lists. The rest is the live proof: contract tests and e2e cells, including `kill -9`, approval-required and submit_output under Codex's MCP approvals, each costing real model calls.

## Proposed tickets, for Adam to pick

1. **runner: apply an agent's mode for every runtime mode.** `configure` sets `modes[runtimeMode]` for every mode, failing closed only for `approval-required`, and `checkRunner` follows. A no-op for Claude and Copilot. S. Can go first, alone.
2. **agents: Codex entry through codex-acp.** Add the `DEFAULT_AGENTS` entry from §3, the install hint, the help text, the resume command, Codex models in the picker, and update decision 14. S. Blocked by 1.
3. **test: Codex in the contract tests and the live matrix.** Contract tests on the cheapest Codex model. Live cells for full-access with network, approval-required (`read-only`), submit_output (does Codex ask approval for the MCP tool?), cancel, and `kill -9` resume. Log the results in `docs/v2/agent-agnostic/e2e-log.md`. M. Blocked by 2.
4. **readiness: sign-in check through ACP `auth/status`** (optional). Add an `agent_signed_out` issue when the agent offers `auth/status`. S. Independent.

Open questions for Adam:
- Should `auto` map to Codex's Auto review (`agent`), or to the cheaper `workspace-write`?
- Should the model picker keep a hard-coded list, or read it from the probe now that two of the three agents list their models?
