# Prior art: AI agents on untrusted issues and fork PRs in GitHub Actions

Researched 2026-12-08. Primary sources only, unless marked **[secondary]** or **[unverified]**. Quotes are verbatim from the source, mostly read from the raw `github/docs` markdown (main branch) or the repo files via `gh api`.

## 1. GitHub docs

### Fork PRs under `pull_request`
- "With the exception of `GITHUB_TOKEN`, secrets are not passed to the runner when a workflow is triggered from a forked repository." (reusable `forked-secrets.md`)
- "The `GITHUB_TOKEN` has read-only permissions in pull requests from forked repositories." Write access is possible only if an admin turns on **Send write tokens to workflows from pull requests**, which exists only for private-repo forks. https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request
- Securely using pull_request_target: "To run untrusted workflow code safely, GitHub restricts these events to a read-only `GITHUB_TOKEN`, withholds access to other secrets, and applies fork approval policies to prevent compute abuse." https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
- `labeled` is an ordinary `pull_request` activity type. The docs give no special rule for it, so on a fork PR a `labeled` run is still read-only and has no secrets, whoever adds the label. The approval check looks at both people: "Both the pull request author and the actor of the pull request event triggering the workflow will be checked to determine if approval is required." (`workflows-from-public-fork-setting.md`). **Consequence:** a label-triggered `pull_request` review that needs `ANTHROPIC_API_KEY` cannot run on fork PRs.

### Approval setting for public forks (current exact wording)
Settings > Actions > General > **Approval for running fork pull request workflows from contributors**:
- **Require approval for first-time contributors who are new to GitHub**. "Only users who are both new on GitHub and who have never had a commit or pull request merged into this repository will require approval to run workflows."
- **Require approval for first-time contributors**. "Only users who have never had a commit or pull request merged into this repository will require approval to run workflows."
- **Require approval for all external contributors**. "All users that are not a member or owner of this repository and not a member of the organization will require approval to run workflows."
- Warning: "When requiring approvals only for first-time contributors (the first two settings), a user that has had any commit or pull request merged into the repository will not require approval. A malicious user could meet this requirement by getting a simple typo or other innocuous change accepted by a maintainer".
- "By default, all first-time contributors require approval to run workflows."
- **Key fact:** "Workflows triggered by `pull_request_target` events are run in the context of the base branch. Since the base branch is considered trusted, workflows triggered by these events will always run, regardless of approval settings." (`workflow-run-approve-public-fork.md`)
- GitHub says these policies exist to limit compute abuse, not to act as a security boundary: "intended to restrict the set of users that can execute workflows ... that could lead to unexpected resource and compute consumption".
- Approving a run: "You should be especially alert to any proposed changes in the `.github/workflows/` directory". https://docs.github.com/en/actions/how-tos/manage-workflow-runs/approve-runs-from-forks
- Source pages: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository

### `pull_request_target`
- Warning: "Running untrusted code on the `pull_request_target` trigger may lead to security vulnerabilities. These vulnerabilities include cache poisoning and granting unintended access to write privileges or secrets."
- Risk: "the job receives the base repository's `GITHUB_TOKEN` and access to repository and organization secrets". The workflow and any checkout without a `ref` come from the default branch. "You must ensure the checked-out code is only ever inspected as data and never executed before using a `pull_request_target` event".
- Pwn requests can also come from other events: "an `issue_comment` or `workflow_run` workflow that fetches and runs a fork's pull request code is vulnerable in the same way."
- **New default policy:** "GitHub provides a default event policy that blocks the `pull_request_target` event in public repositories". "On December 2, 2026, GitHub will enforce the default policy for affected repositories that were using the default `pull_request_target` policy before general availability." To keep using the trigger, a repo must create an Actions event policy that allows it.
- `actions/checkout` now refuses to check out fork PR head refs unless the workflow sets `allow-unsafe-pr-checkout: true`, which is "intentionally named to be easy to spot in code review and static analysis." The protection does not cover `git fetch`, `gh pr checkout` or downloaded artifacts.
- https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target

### `workflow_run`
- It carries the same warning text as `pull_request_target` (cache poisoning, write privileges, secrets). The triggered workflow "is able to access secrets and write tokens, even if the previous workflow was not." The secure-use guide says "For privilege separation between workflows, `workflow_run` is a better trigger" and that such workflows "must not explicitly check out untrusted code". Artifacts from the triggering run are untrusted data.
- https://docs.github.com/en/actions/reference/security/secure-use

### `issues` / `issue_comment`
- Both run with `GITHUB_SHA` = "Last commit on default branch" and `GITHUB_REF` = "Default branch", and "will only trigger a workflow run if the workflow file exists on the default branch."
- The events page never says outright that these events get secrets. That follows from the base-repo context, and the pull_request_target page lists `issue_comment` among events "that run with secrets". Anyone who can open an issue triggers a fully privileged run.
- Advice on `issues`: "Workflows that use the `issues` event without `types` also run for `status_changed`... list the activity types that your workflow needs."

### Default `GITHUB_TOKEN` permissions
Workflow permissions options (enterprise policy page; the repository settings page uses the same two options):
- **Read and write permissions**. Default for orgs and enterprises "Created before February 2, 2023"; "read-only" for those created on or after that date.
- **Read repository contents and packages permissions**: "By default, `GITHUB_TOKEN` has only read access for the `contents` and `packages` scopes."
- **Allow GitHub Actions to create and approve pull requests** "is disabled by default. If you enable this setting, `GITHUB_TOKEN` can create and approve pull requests."
- The workflow `permissions:` key can override these, so anyone with write access can widen them in the workflow file.
- Events created with `GITHUB_TOKEN` do not trigger new runs, except `workflow_dispatch` and `repository_dispatch`. https://docs.github.com/en/actions/concepts/security/github_token
- Another setting: **Require actions to be pinned to a full-length commit SHA**. It applies to GitHub-authored actions too. Reusable workflows can still use tags.

### Environments
- "Use required reviewers to require a specific person or team to approve workflow jobs that reference the environment." Up to six reviewers can be listed, and one approval is enough. A setting can stop the person who started the run from approving it.
- "Secrets stored in an environment are only available to workflow jobs that reference the environment." Those secrets stay locked until a required reviewer approves the job.
- Deployment branch options: "No restriction", "Protected branches only", and selected branch or tag name patterns. "forks with branches that match the protected branch name cannot deploy to the environment." A `refs/pull/*/merge` rule would let `pull_request` runs in.
- https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
- Use for this repo: an environment with required reviewers fits a secret used by a job Adam starts (the parked per-SHA fork review, design doc 4.4). It doesn't fit the `issues`-triggered triage, which must run unattended, so `APEX_API_KEY` stays a repo secret for now (design doc 4.5, item 9).

### Actions cache
- "If a workflow run is triggered for a pull request, it can also restore caches created in the base branch". PR caches are created for `refs/pull/.../merge` and "cannot be restored by the base branch or other pull requests".
- **Newer rule (cache access for low-trust triggers):** only `push`, `workflow_dispatch`, `repository_dispatch`, `delete`, `registry_package`, `page_build` and `schedule` "can create or overwrite caches in the default branch's scope". `pull_request_target` gets read-only cache access, and a failed save only logs a warning. A new `cache-mode` key (`read`/`write`/`write-only`/`none`) exists, and declaring `write` on a low-trust trigger brings the risk back.
- https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching

## 2. GitHub Security Lab: "Keeping your GitHub Actions and workflows secure"
- **Part 1, Preventing pwn requests** (Jaroslav Lobačevski, 2021-08-03). "Combining `pull_request_target` workflow trigger with an explicit checkout of an untrusted PR is a dangerous practice". The fix is to run untrusted code under `pull_request` and send results as artifacts to a privileged `workflow_run`, treating those artifacts as untrusted. A `safe to test` label gate is "still prone to a race condition" (new commits pushed after the label), "should only be used as a temporary solution" and "is also prone to human error". With `persist-credentials` at its default, "any running code can simply read the stored repository token from the disk." https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/
- **Part 2, Untrusted input** (2021-08-04). Lists untrusted contexts: `github.event.issue.title`, `issue.body`, `pull_request.title`, `pull_request.body`, `comment.body`, `review.body`, `head_commit.message`, author name and email, `pull_request.head.ref`, `github.head_ref`, and others. Fix: "set the untrusted input value of the expression to an intermediate environment variable" and double-quote it. https://securitylab.github.com/resources/github-actions-untrusted-input/
- **Part 3, How to trust your building blocks** (2021-08-05). "Even if the `GITHUB_TOKEN` is not explicitly used in a workflow, it's still available for all referenced actions." Pinning to a full SHA is "the safest way to reference a specific snapshot of an action." Keep permissions minimal and set read-only defaults. https://securitylab.github.com/resources/github-actions-building-blocks/
- **Part 4, New vulnerability patterns and mitigation strategies** (Alvaro Muñoz, 2025-01-16). Covers TOCTOU on label and comment approvals: "use the commit SHA rather than the HEAD reference to prevent TOCTOU vulnerabilities". It prefers label gates to `issue_comment` IssueOps. On artifacts: "Treat all downloaded artifacts as potentially malicious", extract them to `/tmp` and validate their outputs. `workflow_run` should filter `branches` and reject fork-origin runs. "Never use a hardcoded list of user names". It recommends CodeQL for Actions. https://securitylab.github.com/resources/github-actions-new-patterns-and-mitigations/

## 3. anthropics/claude-code-action
Source: `docs/security.md` on main @ d305b0f (2026-12-05), https://github.com/anthropics/claude-code-action/blob/main/docs/security.md

- **Who can trigger:** "The action can only be triggered by users with write access to the repository." This is checked for issue, PR, comment, review and `workflow_run` events. For `workflow_run` it checks the upstream actor and the fork owner too.
- **`allowed_bots`:** bots are blocked by default. "Allowed bots are not checked for repository permissions." Combining `'*'` with public-repo events lets "any such App ... invoke this action with a prompt it controls." Docs advise an explicit list.
- **`allowed_non_write_users` (labelled "RISKY" in the docs):** "should only be used for workflows with extremely limited permissions (e.g., issue labeling workflows that only have `issues: write` permission)". It only works with `github_token`, not App auth. When set, the action scrubs secrets from subprocess environments on a best-effort basis, and uses bubblewrap PID isolation on Linux, which "reduces but does not eliminate prompt injection risk". `CLAUDE_CODE_SCRIPT_CAPS` caps how often each helper script can be called. "Do not use a personal access token". The docs recommend `claude_args: '--allowedTools "Bash(gh issue view:*)"'`.
- **Text from others:** "Triggering a run does not make someone else's text a request." Slash commands in another person's issue do not run, "but Claude still reads the body ... so review it first."
- **Fork PRs:** "By default, the action skips pull requests from forks". Opt in with `allow_fork_prs: "true"`. This used to default to true. When the action skips a fork PR, "the step succeeds without Claude's outputs, so a required check that only runs the action passes without a review."
- **PRs from non-write authors (`restrict_untrusted_prs`, on by default):** the action restores `.claude/`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md`, `.husky/` and similar files from the default branch. It replaces `.npmrc`, `bunfig.toml` and `node_modules/`, and denies package managers, test runners, interpreters and shells. "This is a list of common commands, not a sandbox."
- **Recommended pattern for fork test results:** run the tests in a separate `pull_request` workflow with `permissions: contents: read` and set "require approval for all external contributors". Give Claude's job `actions: read`, then mention `@claude`. Job logs count as PR-controlled text.
- **pull_request_target / workflow_run:** "Do not check out an untrusted ref into the workspace root before this action." Check out the base ref at the root and the PR head into a subdirectory, then pass it with `--add-dir pr-head`.
- **Prompt injection:** "External contributors may include hidden instructions through HTML comments, invisible characters, hidden attributes". The action strips these, "but new bypass techniques may emerge." `include_comments_by_actor` and `exclude_comments_by_actor` filter whose comments reach Claude. "Auto mode is a review, not a boundary". For a strict allowlist, use `--permission-mode acceptEdits` or `default`.
- **No auto PRs:** Claude pushes a branch and posts a link, and a human opens the PR.
- **Official issue-triage example** (`examples/issue-triage.yml`): triggers on `issues: [opened]`, sets `permissions: contents: read, issues: write`, and uses `allowed_non_write_users: "*"` with `github_token: ${{ secrets.GITHUB_TOKEN }}` and a `/label-issue` command backed by `scripts/edit-issue-labels.sh`. https://github.com/anthropics/claude-code-action/blob/main/examples/issue-triage.yml
- **anthropics/claude-code-security-review README:** "This action is not hardened against prompt injection attacks and should only be used to review trusted PRs. We recommend configuring your repository to use the 'Require approval for all external contributors' option". https://github.com/anthropics/claude-code-security-review

## 4. Other implementations and incidents

### Implementations
- **google-github-actions/run-gemini-cli**, example `examples/workflows/issue-triage/gemini-triage.yml`. Uses two jobs:
  1. The analysis job has `issues: read`, sets `GITHUB_TOKEN: ''` with the comment "Do NOT pass any auth tokens here since this runs on untrusted inputs", sets `"tools": {"core": []}` so no tools are available, caps the session at `maxSessionTurns: 25`, and passes the issue title and body through `env` into a JSON file.
  2. The label job holds `issues: write` and filters the model's labels against the repo's real label list: "reject invalid ones - we do this just in case someone was able to prompt inject malicious labels."

  The trust guidance (`docs/trust-guidance.md`) says that for untrusted data such as "GitHub issues or pull requests submitted by non-collaborators" workflows should use a minimal tool set (`list_directory`, `read_file`, `grep_search`). It also says "Prefer workflows where the PR review is kicked off intentionally by a maintainer ... and not on forks". https://github.com/google-github-actions/run-gemini-cli/blob/main/docs/trust-guidance.md
- **openai/codex-action** `docs/security.md`. Only users with write access can trigger it by default. `allow-users`, `allow-bots` and `allow-bot-users` widen that, and `allow-bot-users` does not accept `*`. Untrusted input includes PR bodies with HTML comments, commit messages, `AGENTS.md` from PR content, and screenshots. With `allow-users: "*"` expect "API key abuse". The default `safety-strategy: drop-sudo` exists because "read-only access" plus passwordless `sudo` "can be used to expose your `OPENAI_API_KEY`" through procfs. It recommends running Codex as the last step and passing its output to a separate job with write permissions. https://github.com/openai/codex-action/blob/main/docs/security.md
- **github/ai-assessment-comment-labeler** (GitHub Models). Recommends `permissions: issues: write, models: read, contents: read`. The README has no prompt-injection guidance. https://github.com/github/ai-assessment-comment-labeler . **actions/ai-inference**: Aikido flags `enable-github-mcp: true` as the risky setting. https://github.com/actions/ai-inference

### Incidents and research
| Date | Event | Lesson |
|---|---|---|
| 2025-03-14/15 | **tj-actions/changed-files** compromise (CVE-2025-30066, GHSA-mrrh-fwg8-r2c3): existing version tags were moved to a malicious commit that dumped runner memory secrets into logs; more than 23k repos used the action. https://github.com/advisories/GHSA-mrrh-fwg8-r2c3 | A tag can change under you, so pin actions to full SHAs. Logs on public repos are public. The advisory does not state the root cause; the link to reviewdog/action-setup is **[unverified]** here. |
| 2025-05-26 | **Invariant Labs, GitHub MCP "toxic agent flow"**: a malicious public issue led an agent with a broad PAT to copy private-repo data into a public PR. https://invariantlabs.ai/blog/mcp-github-vulnerability | The flaw is in how the agent was set up, not in the MCP server. Limit the agent to one repo and only the scopes it needs. |
| 2025-08-26 | **Nx "s1ngularity"**: a `pull_request_target` workflow echoed the PR title into bash, the repo still used the legacy read/write default token, and the publish workflow accepted `workflow_dispatch`. The attacker stole `NPM_TOKEN`, and the malicious packages ran local AI CLIs to hunt for secrets. https://nx.dev/blog/s1ngularity-postmortem | Pass inputs through `env`, keep tokens read-only, and use OIDC trusted publishing. Nx afterwards turned off pipeline runs "for all external contributors, not just first-time contributors". A follow-up advisory, GHSL-2025-111, found the fix incomplete on other branches: https://securitylab.github.com/advisories/GHSL-2025-111_nrwl_nx/ **[GHSL page not opened]** |
| 2025-12-04 | **Aikido "PromptPwnd"** (Rein Daelman). Google's own gemini-cli issue-triage workflow leaked secrets through an injected `gh issue edit`; Google patched it within 4 days. The same pattern was flagged in Claude Code Action (`allowed_non_write_users: "*"`), Codex (`allow-users: "*"` plus a weakened safety strategy) and ai-inference (`enable-github-mcp`). https://www.aikido.dev/blog/promptpwnd-github-actions-ai-agents | Passing input through `env` stops shell injection but not prompt injection. Its recommendations: "Restrict the toolset available to AI agents"; "Avoid giving them the ability to write to issues or pull requests"; "Treat AI output as untrusted code". |

## 5. Hardening and static checks
- **Pin actions to a full SHA:** GitHub says "Pin references to actions to a commit SHA". The repo-level setting is "Require actions to be pinned to a full-length commit SHA".
- **`persist-credentials`** on actions/checkout: "Whether to configure the token or SSH key with the local git config", default `true`. Since v6 it "stores credentials in a separate file under $RUNNER_TEMP instead of directly in .git/config", so the token is still on disk and code running in the job can read it. Set `persist-credentials: false`. https://github.com/actions/checkout
- **zizmor** (latest v1.33.1, 2026-11-22), https://docs.zizmor.sh/audits/. Relevant audits: `dangerous-triggers`, `template-injection`, `artipacked` ("Detects local filesystem `git` credential storage"), `unpinned-uses`, `cache-poisoning`, `excessive-permissions`, `bot-conditions` ("potentially spoofable bot conditions"), `github-env`, `use-trusted-publishing`. I found no audit specific to AI agents or prompt injection.
- **actionlint** (v1.7.12, 2026-03-30) flags "Script injection by potentially untrusted inputs", for example: `"github.event.pull_request.title" is potentially untrusted. avoid using it directly in inline scripts. instead, pass it through an environment variable.` https://github.com/rhysd/actionlint/blob/main/docs/checks.md
- **CodeQL for GitHub Actions** is recommended by both GHSL Part 4 and GitHub docs. **OpenSSF Scorecard** "flags risky supply chain practices".

## Gaps
- No primary-source doc says in one sentence that `issues`/`issue_comment` runs receive secrets; above it is inferred from the default-branch context and the pull_request_target page.
- The repository settings page does not use the label text "Read repository contents and packages permissions"; that exact label comes from the enterprise policy page.
- The root cause of tj-actions and the GHSL-2025-111 details were not read from a primary source.
