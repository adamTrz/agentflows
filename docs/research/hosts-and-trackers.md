# Beyond GitHub: code hosts and ticket trackers

Research note, 2026-12-06. No code changed. Sources are official docs, OpenAPI specs or vendor repos, linked inline. A claim marked *unverified* is one whose primary page did not render.

## Summary

- Today agentflows reads only from the code host and tracker. Shipped flows never push, comment or open PRs (D8, SPEC §8). So adding a host is mostly a **read** problem: read a ticket, read a PR or MR and its diff, list PRs and their checks.
- The tracker is chosen in `project.json` (`none | azure | github`). The choice is applied in **prompt prose**, copied into 5 agent nodes. Adding a tracker means editing 5 prompts and the golden test, and #80 showed that agents follow that prose unevenly.
- The PR side is GitHub-only in code: `two-axis-review`'s `change` command step runs `gh pr view` and `gh pr diff`, and `morning-digest` and `verify-ticket` tell agents to use `gh pr`.
- The ID parsers (`ticketId`, `prNumber`) know only digits, `#n` and `AB#n`. Jira `PROJ-123`, Linear `ENG-123`, GitLab `!12` and Bitbucket `/pull-requests/12` links all fail them.
- CLIs: `gh` and `glab` are complete. `az repos pr` has no diff and no comment command. Bitbucket has no classic CLI; Atlassian's new `twg` CLI covers Bitbucket Cloud, Jira and Confluence. Bitbucket Data Center has REST only.
- MCP: Atlassian Rovo (Jira, Confluence, Bitbucket Cloud), Azure DevOps (local and remote), GitLab (GA, all tiers), Linear and Notion all have official servers. None covers Bitbucket Data Center or Jira Data Center, as far as their docs say.
- Bitbucket Cloud Issues: Atlassian announced a sunset of Issues and Wikis. A search summary puts the removal on 2026-08-20; the announcement page did not render, so the date is unverified. Either way, don't build for them.
- **Recommended seam:** move the dispatch from prompts into code. Add a `src/platforms.ts` table plus two CLI reads, `agentflows ticket <ref>` and `agentflows pr <ref>`, which flows call from command steps (the #81 pattern). Agents then get the ticket and diff as text and never pick a CLI or MCP to read them.
- **Order:** finish Azure Repos (tracker done, PR side missing), then Jira with either host, then Bitbucket Cloud, then GitLab, then Linear. Bitbucket Data Center and Jira Data Center go last, on demand.
- Knowledge sources (Confluence, Azure Wiki, Notion): don't adapt them. Pass links as input and let the agent's MCP read them.

## 1. What agentflows assumes today

### Code host

| Where | What it assumes |
| --- | --- |
| `flows/two-axis-review.flow.json:192` (`change` command step) | Reads the PR with `gh pr view "$pr" --json number,title,body` and `gh pr diff "$pr"`. Accepts only `#?[0-9]+` or `https?://…/pull/[0-9]+`, so GitLab, Azure and Bitbucket PR links are refused. The local-diff path (`git diff <base>`) is host-neutral. |
| `flows/morning-digest.flow.json:38` | `gh pr list --state open --json …,reviewDecision,statusCheckRollup`. |
| `flows/verify-ticket.flow.json:45` | `gh pr list --search`, `gh pr view … statusCheckRollup`, `gh pr diff`; "for an Azure work item, check its relations for a GitHub pull request link". |
| `src/server/server.ts:137` `prNumber` | `/pull(?:request)?/(\d+)` or `#?\d+`. That covers GitHub `/pull/` and Azure `/pullrequest/`. It misses GitLab `/-/merge_requests/`, Bitbucket `/pull-requests/` and the GitLab `!12` form. |
| `src/server/server.ts:140-147` `prOf` | Builds `<origin>/pull/<n>`, or `/pullrequest/<n>` when the origin has `/_git/`. |
| `src/server/server.ts:150-156` `prRepoMismatch` | Same `/pull(request)?/` regex. Other hosts' links pass unchecked. |
| `src/home.ts:155-161` `remoteLink` | Generic scp and `ssh://` to https; a special case for Azure `v3/` ssh remotes. Works for GitLab and Bitbucket Cloud. Bitbucket DC ssh remotes (`ssh://git@host:7999/<key>/<slug>.git`) map to `https://host/<key>/<slug>`, which is not the DC web URL (`/projects/<KEY>/repos/<slug>`). |
| `src/runtime/interpreter.ts:227-233` | Worktree from `git fetch origin` plus `origin/HEAD`. Host-neutral. |
| `flows/implement-chain.flow.json:113`, D8 | Never commits, pushes or opens a PR. Nothing to port. |

### Tracker

| Where | What it assumes |
| --- | --- |
| `src/server/server.ts:122`, `web/src/api.ts:27`, `src/home.ts:132`, `src/server/server.ts:551`, `src/init.ts:8` | `Tracker.kind` is `"none" \| "azure" \| "github"`. Each list is hard-coded separately. |
| `src/init.ts:9` | `CLI = { github: "gh", azure: "az" }`, used to make detection "certain". |
| `src/init.ts:14-19` `trackerOf` | Only `github.com` and Azure DevOps hosts imply a tracker. The comment calls this a shortcut: "GitHub Enterprise and GitLab are asked, add them with the platform tables". |
| `src/server/server.ts:120` `ticketId` | `/edit/(\d+)`, `?workitem=(\d+)` or `^(AB)?#?(\d+)$`. Digits only. |
| `src/server/server.ts:126-136` `ticketOf` | Link template `${base}/_workitems/edit/${id}` (Azure) or `${base}/issues/${id}` (GitHub). |
| Prompts in `implement-chain:66`, `investigate-and-decide:62`, `ticket-to-fix:47`, `two-axis-review:63`, `verify-ticket:45` | The same paragraph, five times: "If it is a number (`12`, `#12` or `AB#12`) … kind `github`: `gh issue view <n> --repo <tickets.url>`; kind `azure`: `az boards work-item show --id <n>` … no file: go by the `origin` remote … Any other host: do not guess." `test/t3-golden.test.ts:25-40` pins this text. |
| `flows/morning-digest.flow.json:53,70` | "Azure board" and "Bugs" nodes: `az boards query` with WIQL. No GitHub fallback. |
| SPEC §8, every read-only prompt | "never post, comment, change state … on GitHub or Azure". The wording names two hosts. |
| `web/src/App.tsx:172-181` | Tracker picker: None, Azure Boards, GitHub Issues. |

`docs/per-project.md` §6 already marks "Platform tables (code host and tracker types)" as out of scope and waiting on a spec. This note is input for that spec.

## 2. Axis 1: where the code lives

What flows need from a host, in order of how much they use it: read a PR or MR (metadata and diff), list open PRs with review and check state, find the PR for a ticket, and (not today) comment, inline-comment and merge.

| Need | GitHub | GitLab | Azure Repos | Bitbucket Cloud | Bitbucket DC |
| --- | --- | --- | --- | --- | --- |
| Vocabulary, URL | PR, `/pull/12` | MR, `!12`, `/-/merge_requests/12` | PR, `/_git/<repo>/pullrequest/12` | PR, `/<ws>/<repo>/pull-requests/12` | PR, `/projects/<KEY>/repos/<slug>/pull-requests/12` |
| CLI | `gh` | `glab` | `az repos` (azure-devops extension) | none classic; `twg bitbucket` | none (REST) |
| View PR | `gh pr view` | `glab mr view <id\|branch>`, `-F json` [g1] | `az repos pr show --id` [a1] | `twg bitbucket pull-requests get` [t1]; REST `GET …/pullrequests/{id}` [b1] | REST `GET /api/latest/projects/{key}/repos/{slug}/pull-requests/{id}` [d1] |
| Diff | `gh pr diff` | `glab mr diff [--raw]` [g1] | **no CLI command** [a1]; `git diff` of the fetched refs, or REST iterations/changes | `twg … pull-requests diff` [t1]; REST `…/pullrequests/{id}/diff` [b1] | REST `…/pull-requests/{id}/diff/{path}` [d1] |
| List open | `gh pr list --json` | `glab mr list` | `az repos pr list --status active` [a1] | REST `GET …/pullrequests` [b1] | REST `GET …/pull-requests` [d1] |
| Checks | `gh pr checks` (exit 8 = pending) [h1] | `glab ci status [-F json]` [g1] | `az repos pr policy list --id` [a1]; REST PR statuses [a3] | REST `…/pullrequests/{id}/statuses` [b1] | REST `/build-status/latest/commits/{commitId}` [d1] |
| Comment | `gh pr comment` | `glab mr note create -m` (experimental) [g1] | **no CLI command** [a1]; REST threads [a2] | REST `POST …/comments` [b1]; `twg … comment create` [t1] | REST `POST …/comments` [d1] |
| Inline comment | `gh api` only; `gh pr review` has no line flags [h1] | `glab mr note create --file f --line 42` [g1]; REST `position[...]` with base/head/start SHA [g2] | REST thread `threadContext.filePath` + `rightFileStart` [a2] | REST `inline: {path, to\|from, start_to…}` [b1] | REST `anchor: {path, line, lineType, fileType, fromHash, toHash, diffType}` [d1] |
| Merge | `gh pr merge --squash` | `glab mr merge` (auto-merge on by default) [g1] | `az repos pr update --status completed` [a1] | REST `POST …/merge` [b1] | REST `POST …/merge` [d1]; a project/repo HTTP token cannot merge [d2] |
| Auth for agents | `GH_TOKEN`; `GH_ENTERPRISE_TOKEN` + `GH_HOST` for GHES [h1] | `GITLAB_TOKEN` + `GITLAB_HOST`; self-managed supported [g1] | `AZURE_DEVOPS_EXT_PAT` or `az devops login`; `az devops configure -d organization=…` [a4] | API token (Basic email:token, or Bearer); app passwords stopped working 2026-06-09 per the announced schedule [b2][b3] | HTTP access token, Bearer or Basic `x-token-auth` [d2] |
| Official MCP | `api.githubcopilot.com/mcp/`; GHES none [m4] | `https://<host>/api/v4/mcp`, GA, Free+, MRs, pipelines, notes [m3] | `mcp.dev.azure.com/{org}` (Entra only) or `npx @azure-devops/mcp`; PR threads [m2] | Rovo MCP `read_bitbucket` / `write_bitbucket` (PR diff, comments, merge, pipelines; workspace must be linked to an Atlassian org) [m1] | none documented |

Notes:

- **Azure Repos is the odd one on reads.** `az repos pr` has `checkout create list policy reviewer set-vote show update work-item` and nothing for diff or comments [a1]. A `pr` read for Azure is therefore `az repos pr show` plus `git fetch origin <source> <target>` and a local `git diff target...source`. That fits the existing `change` step, which already does a local `git diff`.
- **Bitbucket Cloud has two Atlassian-blessed agent routes**, Teamwork Graph CLI and Atlassian MCP. Atlassian lists both in "Connect your AI coding tools to Bitbucket Cloud" [t2]. `twg` needs a separate Bitbucket token (`twg setup bitbucket`), because OAuth login does not cover Bitbucket [t1]. The older Atlassian CLI (`acli`) has no Bitbucket group, and Atlassian says it plans to deprecate it in favour of `twg` [t3].
- **Bitbucket DC** is REST only, with a different URL shape and token model. No MCP or CLI was found.
- **Check status** means a different thing on each host: GitHub check runs, GitLab pipelines, Azure branch policies plus PR statuses, Bitbucket commit build statuses keyed per commit. A flow that wants "is CI green" needs one normalized answer (`passing | failing | pending | none`), not the raw shapes.

## 3. Axis 2: where tickets and knowledge live

| Tracker | ID format | Read | Write back (status, comment) | CLI | Official MCP |
| --- | --- | --- | --- | --- | --- |
| GitHub Issues | `#123`, `owner/repo#123`; shares the number space with PRs | `gh issue view n --comments` | `gh issue comment`, `gh issue edit`, `gh issue close` | `gh` | GitHub MCP `issues` toolset [m4] |
| GitLab Issues / work items | `#123`, `group/project#123`, `[work_item:123]`; MR is `!123` [g3] | `glab issue view <id\|url> -c` [g1] | `glab issue note`, `glab issue close` | `glab` | `get_work_item`, `save_work_item`, `save_note` [m3] |
| Azure Boards | `123`; `AB#123` is GitHub-side link syntax that works in commit messages, PR and issue descriptions, not in PR titles or comments [z2] | `az boards work-item show --id n --expand relations` [z1] | `az boards work-item update --id n --state … --discussion "…"` (comment = `--discussion`) [z1]; WIQL via `az boards query --wiql` (flat queries only) [z1] | `az boards` | ADO MCP `work-items`, `work` domains [m2] |
| Jira Cloud | `PROJ-123`, uppercase key plus number; also used in branch names and commits [j3] | REST `GET /rest/api/3/issue/{issueIdOrKey}` [j1]; `acli jira workitem view KEY-123 --json` [j2]; `twg jira workitem get` [t1] | REST `POST …/transitions` and `POST …/comment` with the body in ADF JSON [j1][j4]; `acli jira workitem comment-create`, `transition` [j2] | `acli` (to be deprecated), `twg` | Rovo MCP: `createJiraIssue`, `editJiraIssue`, `transitionJiraIssue`, `addOrEditJiraIssueComment` [m1] |
| Jira Data Center | `PROJ-123` | REST (not researched here) | REST | none official | none documented |
| Linear | `ENG-123`, with the same shape as Jira; the API takes it as `id` [l1] | GraphQL `https://api.linear.app/graphql`, `issue(id: "ENG-123")` [l1] | GraphQL `issueUpdate`, comment mutations [l1] | no official CLI found | `https://mcp.linear.app/mcp`, and `/mcp/readonly` [m5] |
| Bitbucket Cloud Issues | n/a | Sunset announced by Atlassian [b4]; a search summary dates the removal of UI and API to 2026-08-20 (announcement body did not render, *unverified*) | — | — | — |

Knowledge sources:

| Source | Read | MCP |
| --- | --- | --- |
| Confluence Cloud | REST v2 `GET /pages/{id}` [c1]; `twg confluence content get` [t1] | Rovo MCP [m1] |
| Azure DevOps Wiki | `az devops wiki page show --path … --wiki … --include-content` (content is off by default) [c2] | ADO MCP `wiki`, `search_wiki` [m2] |
| Notion | `GET /v1/pages/{id}`, then "Retrieve block children" for the content [c3] | `https://mcp.notion.com/mcp`, OAuth [m6] |
| GitLab wiki | — | opt-in `wikis` toolset [m3] |

Ways a flow could reach a tracker:

1. **Per-provider adapters in agentflows** (code calls `gh` / `glab` / `az` / REST). Deterministic, testable, and consistent across Claude, Copilot and Codex. Costs a credential per provider on the machine and code per provider.
2. **The agent's own MCP servers.** No code in agentflows, and OAuth is handled by the agent host. But availability differs per agent and machine. The ADO remote MCP does not support Claude Desktop or Codex, and Claude Code needs a custom Entra app [m2]. Some Rovo features need admin opt-in (API token auth) or an org-linked Bitbucket workspace [m1]. And #80 is the warning: the same prose produced different behaviour on Claude and Copilot.
3. **CLIs named in prompts** (today's approach). Simple, but every new provider edits five prompts, and the agent still picks and parses.

## 4. Recommended seam

Keep it to one table and two reads.

**`src/platforms.ts`**, the "platform table" that `per-project.md` §6 and the `init.ts:14` shortcut comment ask for. One entry per kind, with code hosts and trackers as separate lists:

```ts
type Host = { kind: "github" | "gitlab" | "azure" | "bitbucket" | "bitbucket-dc";
  matches(origin: string): boolean;          // from remoteLink
  prRef(s: string): string | null;           // number from #12, !12, any PR/MR link
  prLink(origin: string, n: string): string;
  cli?: string };                            // for init's "certain"
type Tracker = { kind: "none" | "github" | "gitlab" | "azure" | "jira" | "linear";
  ticketRef(s: string): string | null;       // 12, #12, AB#12, PROJ-123, links
  ticketLink(url: string, id: string): string;
  cli?: string };
```

It replaces the hard-coded kind lists (`server.ts:122,551`, `home.ts:132`, `init.ts:8-19`, `web/src/api.ts:27`, `App.tsx:172`) and the regexes in `ticketId`, `prNumber`, `prOf`, `prRepoMismatch`. The web picker reads the list from `/api/settings` instead of hard-coding options.

**Two read commands**, `agentflows ticket <ref> --project <dir>` and `agentflows pr <ref> --project <dir>`. Each resolves the platform from `project.json` (or the origin) and shells out to the right CLI or REST call. Each prints a plain-text block (title, state, body, comments, links; for `pr`, also the diff and normalized check state). Flows call them from command steps, as `two-axis-review`'s `change` step already does for PRs (#81). The five copied prompt paragraphs then become "The ticket is in the incoming message", and the golden test checks one command instead of five paragraphs. A provider is then one adapter function plus one test fixture. No prompt changes.

**Writes stay out of the seam.** Shipped flows don't write (D8, SPEC §8). When a flow does need to (post review comments, move a ticket), leave it to the agent and its MCP or CLI, behind a Human step. Generalize the prompt wording from "GitHub or Azure" to "the code host or tracker".

**Knowledge stays out too.** A flow takes `docs` links as input, and the agent reads them with whatever it has. At most, add a `project.json` `knowledge: [{ kind, url }]` list that the Start dialog offers.

Why code rather than MCP for reads: a read is the one thing every flow needs, and it must behave the same on every agent. A command step's output is also in the run journal, so a failed read is visible and replayable, unlike an agent that quietly fell back.

## 5. Suggested order

1. **Azure Repos + Azure Boards.** Most of the tracker side exists. The gaps are the `change` step (`gh pr` only), `morning-digest`'s PR node, and `verify-ticket`'s PR lookup. Those gaps are also what drives the seam, since Azure needs the "show + local diff" read. Enterprise-common, and the work item → PR relation is already in the prompts.
2. **Jira (Cloud) with GitHub or Azure Repos.** The first non-numeric ID. This forces `ticketRef` to stop being digits-only, and once kinds come from `project.json`, the Jira/Linear `ABC-123` collision is settled by kind, not by regex. Read through REST with an API token, or through `acli`/`twg` if present. The body is ADF JSON, so the adapter renders it to text.
3. **Bitbucket Cloud (+ Jira).** This is the Atlassian shop pairing. There is no `gh`-like CLI everyone has. Pick REST (API token) as the baseline and `twg` as an optional path. Note the token dates (app passwords off since 2026-06-09 per schedule [b2]).
4. **GitLab (+ GitLab Issues or Jira).** Easiest technically: `glab` covers everything, including inline notes. Do it when someone asks, or earlier as a cheap proof that the seam generalizes.
5. **Linear.** GraphQL read with an API key; one tracker adapter.
6. **Bitbucket DC, Jira DC, GHES.** Only on demand: REST only, no MCP, different URLs, and you need an instance to test against.

## 6. Open questions for Adam

1. Is there a real first user? Which pair do they run (Jira + Bitbucket Cloud, Azure + Azure, something else)? That should override the order above.
2. Reads in code (§4) versus "the agent uses its MCP": are you OK with agentflows holding per-provider read code and asking for a token or CLI per provider?
3. Should flows ever write back (ticket status, PR comments, inline review comments)? Today the answer is no by design. If yes, through agentflows or always through the agent behind a Human step?
4. Does `project.json` need two trackers (for example GitHub Issues for bugs, Jira for features)? Or one tracker plus a `docs` list?
5. Self-hosted instances (GHES, GitLab self-managed, Bitbucket DC, Jira DC): in scope for v-next, or explicitly out?
6. Is "CI is green" a concept flows should get (a normalized check state from `agentflows pr`), or is the raw host output enough for the agent?

## 7. Musings

- The honest size: the code part is small, about a 150-line table plus two read commands with one adapter each. The cost is **test surface and credentials**. Every provider needs a sandbox account or fixture, an e2e cell in the matrix (#28-style), and a token on the machine. Five hosts times four trackers across three agents is a matrix you will not run. Pick pairs, not products.
- Prompt prose is the real risk today, not missing adapters. #80 was a dispatch bug in English. Every new provider added to the prose makes it longer and more agent-dependent. Moving reads into command steps is worth doing even if no new provider ever lands.
- MCP is tempting because it is free for agentflows, but it pushes the variability onto the user's setup: which agent, which servers, which admin toggles. Use MCP for the long tail (knowledge pages, writes) and code for the hot path (ticket and PR reads).
- Atlassian is moving under your feet: `acli` is giving way to `twg`, Rovo MCP v1 becomes v2 on 2027-03-01, app passwords are gone, and Bitbucket Issues and Wikis are sunset. REST with an API token is the stable layer, so build the Atlassian adapters on REST and treat the CLIs as optional.
- Watch the ID collisions: `#12` is a GitHub issue *or* PR, and `ABC-123` is Jira *or* Linear. `AB#12` is a GitHub-side link syntax, not an Azure ID. Resolve by the project's configured kind first and by link shape second; never by regex alone.

## Sources

- [h1] GitHub CLI: https://cli.github.com/manual/gh_pr_checks, https://cli.github.com/manual/gh_pr_review, https://cli.github.com/manual/gh_pr_merge, https://cli.github.com/manual/gh_help_environment
- [g1] glab: https://docs.gitlab.com/cli/, https://docs.gitlab.com/cli/mr/view/, https://docs.gitlab.com/cli/mr/diff/, https://docs.gitlab.com/cli/mr/note/create/, https://docs.gitlab.com/cli/mr/merge/, https://docs.gitlab.com/cli/ci/status/, https://docs.gitlab.com/cli/issue/view/, https://docs.gitlab.com/cli/auth/login/
- [g2] GitLab discussions API: https://docs.gitlab.com/api/discussions/
- [g3] GitLab references: https://docs.gitlab.com/user/markdown/#gitlab-specific-references
- [a1] https://learn.microsoft.com/en-us/cli/azure/repos/pr, https://learn.microsoft.com/en-us/cli/azure/repos/pr/policy
- [a2] https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/create
- [a3] https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-statuses
- [a4] https://learn.microsoft.com/en-us/azure/devops/cli/log-in-via-pat
- [z1] https://learn.microsoft.com/en-us/cli/azure/boards/work-item, https://learn.microsoft.com/en-us/cli/azure/boards
- [z2] https://learn.microsoft.com/en-us/azure/devops/boards/github/link-to-from-github
- [b1] Bitbucket Cloud OpenAPI, https://api.bitbucket.org/swagger.json (paths `/repositories/{workspace}/{repo_slug}/pullrequests/{pull_request_id}/{comments,diff,merge,statuses}`, `commit/{commit}/statuses/build`, and the `comment.inline` schema); human docs: https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/
- [b2] https://www.atlassian.com/blog/bitbucket/bitbucket-cloud-transitions-to-api-tokens-enhancing-security-with-app-password-deprecation
- [b3] https://support.atlassian.com/bitbucket-cloud/docs/api-tokens/, https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/
- [b4] https://community.atlassian.com/t5/Bitbucket-articles/Announcing-sunset-of-Bitbucket-Issues-and-Wikis/ba-p/3193882 (title only rendered)
- [d1] Bitbucket Data Center 10.0 OpenAPI, https://dac-static.atlassian.com/server/bitbucket/10.0.swagger.v3.json (paths under `/api/latest/projects/{projectKey}/repos/{repositorySlug}/pull-requests/{pullRequestId}/…`, `/build-status/latest/commits/{commitId}`, the `RestCommentThreadDiffAnchor` schema)
- [d2] https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html
- [t1] Teamwork Graph CLI: https://developer.atlassian.com/cloud/twg-cli/commands/commands-catalog/, https://developer.atlassian.com/cloud/twg-cli/faq/, https://developer.atlassian.com/cloud/twg-cli/getting-started/how-authentication-works/
- [t2] https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud/
- [t3] https://developer.atlassian.com/cloud/acli/, https://developer.atlassian.com/cloud/acli/reference/commands/
- [j1] Jira Cloud v3 OpenAPI, https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (`/rest/api/3/issue/{issueIdOrKey}`, `/transitions`, `/comment`, `/search/jql`; the comment `body` is ADF)
- [j2] https://developer.atlassian.com/cloud/acli/reference/commands/jira-workitem-view/
- [j3] https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work/
- [j4] https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/, https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/
- [l1] https://linear.app/developers/graphql
- [c1] https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/
- [c2] https://learn.microsoft.com/en-us/cli/azure/devops/wiki/page
- [c3] https://developers.notion.com/reference/retrieve-a-page
- [m1] https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/, https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/, https://support.atlassian.com/atlassian-ai-gateway/docs/authentication-and-authorization/
- [m2] https://github.com/microsoft/azure-devops-mcp, https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server
- [m3] https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/, https://docs.gitlab.com/user/model_context_protocol/mcp_server_tools/
- [m4] https://github.com/github/github-mcp-server
- [m5] https://linear.app/docs/mcp
- [m6] https://developers.notion.com/guides/mcp/get-started-with-mcp
