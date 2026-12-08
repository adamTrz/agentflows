# Sandcastle (mattpocock/sandcastle): research notes

Read on 2026-12-08 through `gh api` at `main`. The docs were downloaded to a throwaway folder outside the repo, and none of its code was run. Paths below are repo paths. `[unverified]` marks inference or claims I did not check.

## 1. What it is

- npm `@ai-hero/sandcastle`, MIT, a TypeScript library plus CLI. A host process calls `run()`, which creates a sandbox, starts an agent CLI inside it with no human at the keyboard, and returns the commits (`docs/guide/why-sandcastle.md`).
- **Agents** (`docs/guide/agent-providers.md`): `claudeCode()`, `codex()`, `copilot()`, `cursor()`, `opencode()`, `pi()`. Custom agent providers are possible (`docs/guide/agent-provider-api.md`).
- **Sandbox providers** (`docs/guide/kinds-of-sandbox.md`, `api-report/sandboxes-*.api.md`):
  - *Bind-mount* (repo mounted from the host): `docker()`, `podman()`.
  - *Native* (OS process sandbox, host tools read-only): `bwrap()` on Linux/WSL2, `seatbelt()` on macOS (`sandbox-exec`, deny-by-default profile). ADR `docs/adr/0024-native-sandbox-providers.md`.
  - *Isolated* (cloud, own filesystem): `e2b()`, `modal()`, `sprites()` (Fly.io), `vercel()` (Firecracker microVM), `daytona()`.
  - `noSandbox()` runs on the host with nothing hidden.
  - Custom providers: `createBindMountSandboxProvider()` and `createIsolatedSandboxProvider()`. The built-in set does not grow on request (`.out-of-scope/built-in-sandbox-providers.md`).
- **API** (`docs/guide/run.md` → `RunOptions`): `agent`, `sandbox` (both required), `cwd`, `prompt` | `promptFile` + `promptArgs`, `maxIterations` (loop until `completionSignal`, default `<promise>COMPLETE</promise>`), `idleTimeoutSeconds` (600), `completionTimeoutSeconds`, `branchStrategy`, `copyToWorktree`, `hooks` (host and sandbox), `name`, `logging`, `resumeSession`, `output` (structured output via `Output.object()`), `signal` (AbortSignal), `timeouts`. `RunResult` gives `commits`, `branch`, `stdout`, `iterations[]` (sessionId, usage, contextWindow), `preservedWorktreePath`, `resume()` and `fork()`. Lower-level calls: `createSandbox()` and `createWorktree()` (`docs/guide/create-sandbox.md`).
- **Code in, results out** (`docs/guide/where-commits-land.md`, `src/syncIn.ts`, `src/syncOut.ts`):
  - Branch strategies are `head` (the current branch), `merge-to-head` (a temp `sandcastle/*` branch merged back) and `branch` (a named branch). Isolated providers refuse `head`.
  - Bind-mount providers mount a host git worktree in `.sandcastle/worktrees/`, plus `.git`. `.git/config`, the hooks and `info` are mounted read-only. Host-side git ignores repo hooks and program-naming config.
  - Isolated providers run `git bundle create --all` on the host, copy the bundle in, and `git clone` from it. Results come back as `git format-patch` → `git am --3way`, plus `git diff HEAD` for uncommitted work and copied untracked files. Every path is checked to stay inside the worktree and out of `.git` (`src/syncOutPaths.ts`). Artifacts are saved to `.sandcastle/patches/<ts>/` first.
  - **Output is local commits only.** Sandcastle does not push or open PRs. Sandcastle's own Actions do that in later workflow steps (`.github/workflows/agent-implement.yml`).

## 2. Security properties

- **Agent secrets go in as plain env vars inside the sandbox.** `.sandcastle/.env` holds `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` and others. The docs say "every key with a value reaches the sandbox, not only the agent" (`docs/guide/pieces-of-a-run.md#agent-logins-and-env`, `docs/guide/environment-variables.md`). There is no credential proxy or broker. Since 0.19.0, values are kept off the `docker run` command line (#1814/#1816). Issue #976 (`op://` secrets) is open.
- **GitHub token:** `GH_TOKEN` is documented as going *into* the sandbox, so the agent's `gh` can manage issues and open PRs (`environment-variables.md#gh-token`). It is optional: leave it out and the sandbox has no GitHub token. Host git credential helpers are cleared and rewritten for git commands that run in the sandbox (`src/hostGitConfig.ts`) [mechanism read only in outline]. Cloud-provider keys (`E2B_API_KEY`, `VERCEL_TOKEN` and others) are read on the host, and the docs say to keep them out of `.env`.
- **Filesystem:**
  - Native and Docker sandboxes hide the home directory, `~/.ssh`, `~/.claude` and `~/.config/gh`, and give the agent a private home.
  - Under Seatbelt, file metadata outside the sandbox can still be read, the Keychain is not covered (#1311 is open), and a `setsid` child can outlive the sandbox (`kinds-of-sandbox.md#containment`).
  - Docker on Linux, and bwrap, share the host kernel (runc). Docker Desktop on a Mac runs in a VM. Only the cloud providers give a microVM.
- **Network egress:**
  - `docker()`: `network` picks a Docker network, and the default is the bridge with full internet. There is no allowlist, but you could attach the container to an internal network that has your own egress proxy [DIY].
  - `seatbelt()`: `network: "host" | "none"`. `"none"` also blocks the model API, so the agent can't run [inferred].
  - `bwrap()`: no network option. The network is open, host localhost included.
  - Cloud providers pass through their SDK's own controls: Vercel `networkPolicy` (`docs/guide/sandboxes-vercel.md`), E2B `allowInternetAccess`/`network`, Daytona `networkBlockAll`/`networkAllowList` (`docs/research/sandbox-provider-config.md` L162-164) [platform behaviour unverified].
  - No built-in model-API-only allowlist exists anywhere. #840 (proxy docs) is open.
- **GitHub Actions:** it runs there. Sandcastle's own `agent-implement.yml` and `agent-review.yml` run it on `ubuntu-latest`, **but with `noSandbox()`** (`.sandcastle/agent-workflows/implement/implement.ts`), with job-level `GH_TOKEN: secrets.GITHUB_TOKEN` (contents, issues and PR write) and the OAuth token both in the agent's environment. Their only gate is a maintainer applying a label. Issue #870, open: prompt injection via a comment added after the label is applied. Issue #1046, open: same concern. `docker()` should work on Linux runners. `bwrap()` on Ubuntu 24.04 needs an AppArmor profile, and so needs sudo (`docs/guide/guide-bwrap.md` §3). On a Mac, `seatbelt()` needs no daemon, and `docker()` needs Docker Desktop.
- Other security work: #1782 (closed) was a fail-open worktree cleanup an agent could trigger.

## 3. Maturity

- v0.19.0 (2026-12-05). The repo was created 2026-03-17, has about 9.5k stars and 97 open issues.
- Releases are very frequent: 9 tags from 2026-11-27 to 2026-12-05. `1.0.0-v1-next.*` prereleases were published to npm daily from 2026-12-06 (a `release/v1` branch, with an API that may change; seatbelt there reportedly lacks `network`, per sandbox-provider-config.md L174 [unverified]).
- MIT licence, with 2 runtime dependencies and the cloud SDKs as optional peers.
- Security-relevant open issues: #870, #1046 (their own CI pattern), #1311 (Keychain), #976 (plaintext `.env`), #840.

## 4. Fit for agentflows

**(i) Repro script from an untrusted issue, inside GitHub Actions.** This is possible with `docker()` on the runner: no `GH_TOKEN` in `.env`, `capDrop: ["ALL"]`, `runArgs: ["--security-opt","no-new-privileges"]`, plus memory, CPU and PID limits.
- *Missing:* a way to keep the model key out of the container. It would sit in the agent's environment. To match our current root-owned proxy we would pass `ANTHROPIC_BASE_URL` pointing at a host proxy and a dummy key via `env` [DIY, untested].
- *Missing:* an egress allowlist, so we would need our own network and proxy.
- *Must avoid:* job-level `GITHUB_TOKEN` in the environment of the step that calls `run()`. The docker env is allowlisted, so it would not leak through env [inferred]. Also avoid `actions/checkout` persisting the token in `.git/config`, which is mounted read-only but readable (use `persist-credentials: false`) [inferred].
- Simpler for a pure repro with no agent: plain `docker run --network none` adds little beyond what Sandcastle gives.

**(ii) Implementing agent on an outsider's issue, on the maintainer's Mac.** `seatbelt()` hides `~/.config/gh`, `~/.ssh` and `~/.claude`, and gives no `GH_TOKEN` unless one is added. Commits come back locally and the maintainer pushes them.
- *Missing:* the model token still sits inside the sandbox as an env var, so injected code can steal it.
- *Missing:* network is all-or-nothing, and the open network includes host localhost services (the agentflows server and dev databases).
- *Missing:* Keychain coverage is untested, it is a shared kernel, and detached processes survive.
- `docker()` on Docker Desktop (a VM) or `vercel()`/`e2b()` (microVM, egress policy) are stronger. A cloud provider costs per run, and `git bundle --all` ships every local branch to the cloud.
- Either way, the returned commits are untrusted. Never run `npm install` or tests from them on the host unreviewed. Sandcastle's docs warn about this for git config too (`where-commits-land.md`).

**(iii) Backend for agentflows agent steps.** It is a good conceptual match: steps, loop/completion signal, structured output, resume/fork, timeouts and AbortSignal.
- *Gaps:* it drives agent CLIs headless (stream-json), not over ACP, which our runner uses [our side, verify].
- *Gaps:* it owns worktree and branch management, which overlaps agentflows' own.
- *Gaps:* no interactive approvals, no push or PR step, and no secret broker.
- *Gaps:* pre-1.0 churn with a v1 rewrite in flight.
- The realistic approach is to borrow the sandbox-provider layer (or reimplement `docker`/`seatbelt` profiles and `syncOut` path checks) rather than embed `run()`. Alternatively, wrap it as an optional step type once v1 settles.
