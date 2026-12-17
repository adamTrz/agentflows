# Manual QA: a second, clean machine

**Run it with the wizard:** [`scripts/qa-second-machine.sh`](../../scripts/qa-second-machine.sh). It walks the setup checklist, runs each scenario's commands and keeps their output, asks you only what a person has to judge, and writes the results table and a gaps list to `~/af-qa/qa-wizard/`. Pick a setup (common, Claude, Codex, GHE or Bitbucket), skip any scenario, and quit and re-run to resume. `scripts/qa-second-machine.sh --help` lists the options. This page stays the reference for what each scenario checks.

A manual test plan for the latest `agentflows-studio` on npm, at least 0.4.1 (command `agentflows`), on a machine that has never had Flows on it. It covers four setups:

- **A.** GitHub Enterprise (GHE), with GitHub Copilot as the agent.
- **B.** Claude Code through `claude-agent-acp`.
- **C.** A test repo on Bitbucket.
- **D.** Codex through `codex-acp`, new in 0.4.0 (#153).

**Use 0.4.1 or later, once it ships with the #174 fix.** In 0.4.0 and older from npm, every agent step that returns a result fails with "the agent did not return a result": the `submit_output` MCP server path points at a `.ts` file the package doesn't ship (#174, still open on 2026-12-08; its fix is planned for 0.4.1). On those versions only rows 0.1 to 0.4 mean anything, and every agent row is expected to fail. Before the rerun, check that #174 is closed and named in the release notes. The wizard installs the latest release, warns when it's older than 0.4.1, and runs an agent row judged on an older release again.

What is and isn't built, as of 2026-12-08:

- **GitHub Enterprise** support is agreed but not built. `init` only infers a tracker for `github.com` and Azure DevOps (`src/init.ts`, `trackerOf`). Flows reach GitHub through `gh` in command steps and prompts, so GHE works only where `gh` picks the right host by itself. The A scenarios check where that holds and where it breaks.
- **Bitbucket** isn't supported. The C scenarios check what works anyway: the local diff review, the simulator, and agent steps that use the agent's own tools. They also check that the failures are clear, not silent. Record each gap in [Gaps](#4-gaps-to-turn-into-tickets).
- **MCP servers:** agents use whatever MCP servers the user set up for them, such as Atlassian or Figma. Flows don't configure them. Scenario B6 checks this.
- **Agent steps ask before they act** (#150, released in 0.4.0): a step with no `runtimeMode` runs `approval-required`, except implement-chain's Build, which runs `full-access`. See [Permission questions](#permission-questions-150). The earlier plan ran some scenarios twice, on 0.3.1 and again after #150. 0.4.0 and later hold #150, so every scenario runs once.
- **Codex** runs through `codex-acp` 2.13.0, which brings its own `codex`. Each runtime mode sets a Codex mode: `approval-required` is `read-only` (it asks before edits and network), `full-access` is `agent-full-access`. Its contract tests and live cells (#116) aren't done yet, so the D scenarios are its first run on a clean machine.

**Write limits.** Flows may write only to `adamTrz/agentflows-playground` on github.com. For GHE and Bitbucket, make your own throwaway repos (one on the GHE instance, one in a Bitbucket workspace) and point every scenario at those. The shipped flows are read-only on the host: none of them commits, pushes, comments or opens a PR. Even so, use only throwaway repos.

Run order: [1. Setup](#1-machine-setup-checklist), then 0 (common), B, D, A, C. B goes first because it is the supported path, and a B failure makes later results hard to read. D comes next: it is supported, but new. Within each group, the scenarios are in order of value.

## 1. Machine setup checklist

Do these once, and tick each one off.

- [ ] **Node 26.** `node --version` prints `v26.x`. Use 26.14.0 or newer if you can, because it bundles npm 11.21. Install it with nvm, fnm or the installer. Record the exact version.
- [ ] **git**, with `git config --global user.name` and `user.email` set. Some steps make worktrees.
- [ ] **A data folder for this QA**, so the results can be zipped and wiped afterwards:
  ```sh
  export AGENTFLOWS_HOME=~/af-qa            # put it in your shell profile for the whole session
  export AGENTFLOWS_WORKTREES=~/af-qa/worktrees
  ```
- [ ] **Install.** Do the `npx` path first (scenario 0.1), then the global install:
  ```sh
  npm i -g agentflows-studio@latest            # 0.4.1 or later
  agentflows --help                          # prints the command list
  npm ls -g agentflows-studio                # record the version
  ```
- [ ] **Claude Code agent (B):**
  ```sh
  npm install -g @agentclientprotocol/claude-agent-acp@0.113.0
  claude-agent-acp --version || which claude-agent-acp
  ```
  Sign in to Claude Code on this machine (run `claude` once and log in). The adapter uses that login.
- [ ] **Codex agent (D):**
  ```sh
  npm install -g @agentclientprotocol/codex-acp@2.13.0
  npm ls -g @agentclientprotocol/codex-acp       # record the version
  codex login                                    # ChatGPT sign-in in the browser, or an API key
  codex login status                             # exits 0 when signed in
  ```
  `codex-acp` brings its own `codex`, which may not be on PATH. The wizard finds it under the global `node_modules`, or offers `npm install -g @openai/codex` for signing in. On a machine with no browser, use `codex login --device-auth` (turn on device codes in ChatGPT's security settings first). `codex login status` ignores `CODEX_API_KEY`, so prefer a real sign-in. Record which sign-in you used.
- [ ] **Copilot agent (A):** install the Copilot CLI, then sign it in to your **GHE** account by the method in the Copilot CLI docs for GHE. Check `copilot --version`. Record which sign-in method worked. The A1 scenario checks that `copilot --acp` opens a session.
- [ ] **gh for github.com** (playground): `gh auth login` and pick github.com. `gh auth status` lists it.
- [ ] **gh for GHE (A):**
  ```sh
  gh auth login --hostname <ghe-host>        # e.g. github.example.com
  gh auth status                              # lists github.com and <ghe-host>
  gh repo view <ghe-host>/<owner>/<ghe-test-repo>
  ```
  Don't export `GH_HOST`, in any terminal. Inside the GHE clone, `gh` takes the host from the git remote, and the flows name the host themselves: the trusted read runs `gh api graphql --hostname <host>`, other reads pass `--repo https://<host>/<owner>/<repo>`, with the host taken from `tickets.url`, the remote or the link, and `agentflows checks` takes the host from a PR link, or else from the remote (#209). Agents get only an allowlist of the server's environment (`PATH`, `HOME`, `LANG`, `TERM`, `LC_*` and the few run and sign-in variables listed in `src/runner/agent-env.ts`) plus their `agents.json` `env` (#128). So a `GH_HOST` exported before `agentflows serve` or `start` reaches `command` steps, which get the whole environment, but not agent steps; keys such as `GH_TOKEN` or `*_API_KEY` reach an agent only when its `agents.json` `env` names them. A leftover `GH_HOST` sends the B and C scenarios' `gh` to GHE, so `unset GH_HOST` if it's set.
- [ ] **Bitbucket (C):** a throwaway repo in a workspace you own, cloned over https or ssh. Optional but useful for C4 and C5: the Atlassian Rovo MCP server added to Claude Code (`claude mcp add ...`, as in Atlassian's docs) with the workspace linked to an Atlassian org, or the `twg` CLI with `twg setup bitbucket`.
- [ ] **Test repos.** Clone each, and in each one leave a small uncommitted change to review (edit one function, add one test):
  ```sh
  mkdir -p ~/qa && cd ~/qa
  gh repo clone adamTrz/agentflows-playground playground
  git clone https://<ghe-host>/<owner>/<ghe-test-repo>.git ghe
  git clone <bitbucket clone link> bb
  ```
  In the GHE and Bitbucket repos, also open one PR from a branch with a small change, and file one issue (GHE) or Jira ticket (if you have Jira). The PR and the issue are for read scenarios only.
- [ ] **A second terminal running the canvas** for the whole session, with the same environment:
  ```sh
  agentflows serve                           # leave it running; open the link it prints
  ```
  Human steps and permission questions are answered there, or with `agentflows answer <run> <step> <choice>` from a third terminal.

### Permission questions (#150)

- Since 0.4.0, each agent step without a `runtimeMode` stops at questions named `<step>/permission-<n>`, shown on the step's node with Approve and Deny. `agentflows answer <run> <step>/permission-<n> approve` from the CLI works too. While a question is open, the agent's 45-minute timeout is paused. The Start dialog lists "Agent steps run in", with each step's mode and where the mode comes from.
- What asks differs per agent: Claude asks in its `default` mode, Copilot with `allow_all` off, and Codex in its `read-only` mode, which asks before edits and network.
- Check that `$AGENTFLOWS_HOME/config.json` has no `runtimeMode` before the agent scenarios. If it has one, that value wins over the default. The wizard checks before every agent row and offers to move it aside until the row ends.
- To run unattended, set `{ "runtimeMode": "full-access" }` in `config.json` (B7 checks this).

## 2. Scenarios

Each scenario lists its goal, steps, the expected result, and what to record. "Record" always includes the run id (printed by `start` and `sim`, and shown in the run list), the ending, and a screenshot of the run canvas when something looks wrong. A run folder is `$AGENTFLOWS_HOME/runs/<id>/`. Its `log.jsonl` and `steps/*.jsonl` are the evidence to attach to a gap ticket.

### 0. Common (any setup, do first)

#### 0.1 First run with npx (publishing.md step 6)

- **Goal:** the package runs on a clean machine with no install, no agent and no config.
- **Steps:**
  ```sh
  cd ~/qa/playground
  npx agentflows-studio@latest serve           # leave it running; open the link it prints
  # in another terminal:
  npx agentflows-studio@latest sim two-axis-review --input project=$PWD
  ```
- **Expected:** the home page lists the 8 built-in flows, each marked built-in. The sim run shows up in the run list and on the run canvas, live, and ends at `clean` or `findings`. No token is spent and no agent is needed. Nothing is written outside `$AGENTFLOWS_HOME`.
- **Record:** time to first page, any npm warnings (any experimental SQLite warning is a gap: Flows hides it on Node 24 and 26), the ending, and `ls $AGENTFLOWS_HOME`.

#### 0.2 Agent detection and readiness

- **Goal:** `agents` and `check --runner` describe this machine truthfully.
- **Steps:**
  ```sh
  agentflows agents
  agentflows check
  agentflows check --runner
  agentflows check --runner --agent claude
  ```
- **Expected:** `agents` finds `claude`, `copilot` and `codex` (whichever are installed), lists their models and modes, and exits 0 when at least one runs. `check` marks all 8 flows ready. `check --runner` flags each step whose model has no agent here, or whose model the agent doesn't offer (for example `claudeAgent/claude-opus-5-5`, which `claude-agent-acp` lists as `opus`), and names the `substitutions.json` line to add. With `--agent claude`, those issues go away once the adapter is installed. Before the Claude setup (B) installs it, every flow is NOT READY with "claude-agent-acp is not on PATH" and the install command: that is the expected result, not a failure. The wizard shows each distinct line once.
- **Record:** the full output of each command, which models each agent lists, and whether any message tells you what to do next.

#### 0.3 Runner without agents (`live-smoke`)

- **Goal:** the runner, the parallel join, the retry loop and a Human step work without any agent.
- **Steps:**
  ```sh
  cd ~/qa/playground && rm -f retry-ok
  agentflows start live-smoke --input project=$PWD
  # it waits at "approve": answer on the canvas, or in another terminal:
  agentflows answer <run> approve yes
  rm -f retry-ok
  ```
- **Expected:** `left` passes. `right` fails once, then `retry` sends it back and it passes. The join fires, the question shows as "Needs you" on the canvas, and the answer ends the run at `ok`. `start` returns once the run ends.
- **Record:** the step names (`right`, `right#2`, ...), whether the answer from the CLI shows on the canvas at once, and the ending.

#### 0.4 `init` on the playground

- **Goal:** `init` sets up a github.com repo, asking only for the ticket tracker (#511).
- **Steps:**
  ```sh
  cd ~/qa/playground && agentflows init
  cat .agentflows/project.json
  git status --short                          # do not commit it
  ```
- **Expected:** one question, the tracker, with `github` suggested and a line per tracker saying what it needs; Enter keeps `github`, and `init` ends with "GitHub Issues is set up." `project.json` is `{"tickets":{"kind":"github","url":"https://github.com/adamTrz/agentflows-playground"},"code":{"url":"https://github.com/adamTrz/agentflows-playground"}}`. The repo shows on the home page's project picker.
- **Record:** each question asked, and the file. Afterwards, `rm -rf .agentflows` so later scenarios start clean, or keep it and note that you did. With it removed, a serve restarted before B4 needs `--skip-doctor`, since doctor fails on a picked project with no `project.json`.

### B. Claude Code through claude-agent-acp

Use the playground clone, and `unset GH_HOST` in this terminal.

#### B1. Local diff review on Claude

- **Goal:** the main read-only flow runs end to end on a real agent.
- **Steps:**
  ```sh
  cd ~/qa/playground                           # with your uncommitted change
  agentflows start two-axis-review --input project=$PWD --agent claude
  ```
  Watch it on the canvas.
- **Expected:** `change` prints the diff. `standards` and `spec` run in parallel, each claim checker runs, and the run ends at `clean` or `findings` with one report that keeps Standards and Spec apart. Each agent step stops at one or more `<step>/permission-<n>` questions. Approving them lets the run finish. Denying one should not crash the step: the agent goes on without that action, or finishes with a message that says what it couldn't do. The working tree is unchanged (`git status` shows only your change).
- **Record:** the duration, and the number of permission questions per step. Note whether each question's text tells you what the agent wants to run. Note whether a denial leads to a clear result, and whether the 45-minute timeout stayed paused while a question was open (leave one unanswered for a few minutes). Record any edit to the working tree, which is a bug either way.

#### B2. PR review on the playground

- **Goal:** the GitHub PR path works on github.com with Claude.
- **Steps:** open a small PR in `adamTrz/agentflows-playground` (it's the only repo flows may write to; this PR is made by you, not by a flow). Then:
  ```sh
  agentflows start pr-review --input project=$PWD --input pr=<number> --agent claude
  agentflows start pr-review --input project=$PWD --input pr=https://github.com/adamTrz/agentflows-playground/pull/<number> --agent claude
  ```
- **Expected:** `change` shows `PR #<n>: <title>`, the body and the diff. Approve the permission questions as they come. The run ends at `clean` or `findings`. Nothing is posted on the PR.
- **Record:** whether both forms work, and the PR's comment and review list afterwards (it must be empty).

#### B3. Substitution instead of `--agent`

- **Goal:** a flow whose models have no agent here runs through `substitutions.json`, and the run records the swap. `two-axis-review` names `claudeAgent/claude-opus-5-5`, which `claude-agent-acp` doesn't offer by that id (it lists `opus`), and `acpRegistry_github_copilot/gpt-6.1-terra` for its flow default, which has no agent while Copilot isn't installed. Both need a line.
- **Steps:** first, on the canvas, with no `substitutions.json`: open `two-axis-review` and press Start. The dialog shows the inputs, "Flows runner" and an **Agent** picker. Leave the picker on "Each step on the agent its model names" and press Start. The dialog should then say "Some steps cannot run here as written" and ask, per model, which agent to run it on. Press Cancel. Then:
  ```sh
  agentflows check two-axis-review --runner          # names a line per model
  echo '{ "claudeAgent/claude-opus-5-5": "claude/opus", "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }' > $AGENTFLOWS_HOME/substitutions.json
  agentflows check two-axis-review --runner          # now clean
  agentflows start two-axis-review --input project=$PWD
  ```
  Without the file, `start` refuses the run and names the line to add; no run is made. The wizard writes every line `check` suggests.
- **Expected:** `check` names the exact lines (use the targets it suggests if they differ from the example), the run starts without `--agent`, and each step's details show the substitution, any options it dropped (`reasoning_effort`) and the model that ran.
- **Record:** the lines `check` suggested, whether the Start dialog asked, and how the step shows the substitution. Delete `substitutions.json` afterwards if A needs Copilot.

#### B4. Implement chain up to the ship question

- **Goal:** a write flow runs in its own worktree and stops before anything leaves the machine.
- **Steps:** file a small issue in the playground (for example "add a `sum` helper with a test"), then:
  ```sh
  agentflows init --yes                        # if 0.4 removed it
  agentflows sim implement-chain --input project=$PWD --input ticket=<n>      # dry run first
  agentflows start implement-chain --input project=$PWD --input ticket=<n> --input verify="<test command>" --agent claude
  ```
  Answer `approve-plan` with "implement". At `approve-ship`, read the PR title and body, then answer "reject".
- **Expected:** Plan reads the issue through the trusted read (`gh api graphql --hostname <host>`, #229), not `gh issue view`. Build works only in a new worktree under `$AGENTFLOWS_WORKTREES`. Verify runs your test command. The review subflow runs as a child run you can drill into, and the run ends at `rejected`. Nothing is committed, pushed or opened (`git log origin/main..`, `gh pr list`). Build runs `full-access` (the flow sets it) and asks nothing, while Plan and the review steps ask.
- **Record:** the worktree path, whether the clone's own working tree was touched, the number of Build visits, and anything on the remote (must be nothing).

#### B5. Crash and resume

- **Goal:** a run survives its runner dying, and cancel works.
- **Steps:** start B1 again, and answer its permission questions on the canvas. While `standards` is Working, kill the runner (`pkill -f "agentflows.* run "`, or close the terminal running `start`). Then:
  ```sh
  agentflows run <run>                         # or restart `serve`, which restarts orphaned runs
  ```
  On another run, press Ctrl-C in the `start` terminal mid-step.
- **Expected:** the resumed run keeps finished steps, continues or redoes the open one, and ends normally with the same step names. Ctrl-C marks the step and the run cancelled, and no agent process is left (`ps aux | grep -E "claude-agent-acp|copilot --acp"`).
- **Record:** whether the open step was resumed or redone, any duplicate steps, and leftover processes.

#### B6. A step uses your own MCP server (exploratory)

- **Goal:** an agent step can use an MCP server you set up for the agent (Atlassian, Figma or another), and the run shows what it used.
- **Steps:** have at least one MCP server added to Claude Code and signed in (`claude mcp list`). Save this personal flow as `$AGENTFLOWS_HOME/flows/mcp-probe.flow.json`:

  ```json
  {
    "format": "agentflows/v1",
    "id": "mcp-probe",
    "name": "MCP probe",
    "version": 1,
    "description": "One agent step that must use one of the user's own MCP servers. QA only.",
    "inputs": [
      { "id": "project", "required": true },
      { "id": "ask", "required": true, "description": "What to read, and with which MCP server" }
    ],
    "project": "{{input.project}}",
    "start": ["read"],
    "nodes": [
      { "id": "read", "kind": "agent", "name": "Read with MCP", "position": { "x": 0, "y": 0 },
        "prompt": "READ ONLY: never create, edit, comment on or change anything, anywhere.\n\n{{input.ask}}\n\nUse only your configured MCP servers for this, no CLI and no web fetch. Start your message with a line `MCP: <server> / <tool>` for each MCP tool you called, then what you read. If no MCP server can do it, take the blocked exit and list the MCP servers you have.",
        "exits": [{ "id": "done", "name": "Done" }, { "id": "blocked", "name": "Blocked" }] },
      { "id": "ok", "kind": "end", "name": "Read", "position": { "x": 300, "y": 0 } },
      { "id": "no-mcp", "kind": "end", "name": "No MCP for it", "position": { "x": 300, "y": 150 } }
    ],
    "edges": [
      { "from": "read", "exit": "done", "to": "ok" },
      { "from": "read", "exit": "blocked", "to": "no-mcp" }
    ]
  }
  ```

  ```sh
  agentflows check mcp-probe                   # "ready ... (personal)"
  agentflows start mcp-probe --agent claude --input project=$PWD \
    --input ask="Read Jira issue <KEY-123> with the Atlassian MCP server and summarize it."
  agentflows start mcp-probe --agent claude --input project=$PWD \
    --input ask="Read the Figma frame <link> with the Figma MCP server and list its layers."
  agentflows start mcp-probe --agent claude --input project=$PWD \
    --input ask="Read the Linear issue ENG-1 with the Linear MCP server."   # a server you don't have
  ```
  Repeat one call with `--agent copilot`, using an MCP server set up for Copilot.
- **Expected:** with a server present, the run ends at `ok` with `MCP:` lines and real content, and the transcript shows the MCP tool calls. With no server, it ends at `no-mcp` and lists the servers it has; it doesn't make content up. Each MCP tool call is expected to show as a permission question. Record whether it does.
- **Record:** which servers the ACP session saw (Claude Code's user and project MCP config, and whether it matches an interactive `claude` session). Record whether an MCP OAuth sign-in that has expired shows as a clear failure or as a hang until the timeout. Record whether the permission question names the MCP tool. Also record a server that loads interactively but not over ACP. That would be a gap.

#### B7. Unattended run under approval-required

- **Goal:** an unattended run that hits a permission question is visible, not stuck in silence.
- **Steps:** start B1 and leave every question unanswered. From another terminal:
  ```sh
  agentflows wait <run>
  ```
  Then set `{ "runtimeMode": "full-access" }` in `$AGENTFLOWS_HOME/config.json`, and start B1 again.
- **Expected:** `wait` returns "needs you" with the question name. The canvas home shows the run as needing you. With config.json `full-access`, no questions appear, and the Start dialog says the mode comes from config.json.
- **Record:** what `wait` prints, whether a macOS notification appears, and whether the opt-out is easy to find from the error or the dialog.

### D. Codex through codex-acp

Use the playground clone, and `unset GH_HOST` in this terminal. Run every agent step on Codex: `--agent codex`, which uses Codex's default model.

#### D1. Codex sign-in and detection

- **Goal:** Codex is signed in, found and described truthfully, and a signed-out Codex says what's wrong.
- **Steps:**
  ```sh
  codex login status
  agentflows agents --agents codex
  agentflows check --runner --agent codex
  env -u CODEX_API_KEY -u OPENAI_API_KEY CODEX_HOME=$(mktemp -d) agentflows agents --agents codex   # a signed-out Codex
  ```
- **Expected:** `agents` finds `codex` (`codex-acp`), a session opens, and it lists Codex's models and a `mode` option with `read-only`, `workspace-write`, `agent` and `agent-full-access`. `check --runner --agent codex` marks every flow ready. With an empty `CODEX_HOME`, the session fails: Flows has no sign-in check yet, so this is a failed probe session (the Codex research, #113, suggests ACP `auth/status`).
- **Record:** the model list, the `codex-acp` version and the sign-in method. Record the signed-out message, and whether it says to sign in to Codex or only that a session failed. If you use the keyring credential store, an empty `CODEX_HOME` may still be signed in: record that.

#### D2. Local diff review on Codex

- **Goal:** the main read-only flow runs end to end on Codex, in its `read-only` mode.
- **Steps:**
  ```sh
  cd ~/qa/playground                           # with your uncommitted change
  agentflows start two-axis-review --input project=$PWD --agent codex
  ```
  Answer the permission questions on the canvas. Deny one.
- **Expected:** the same as B1: the run ends at `clean` or `findings`, and the working tree is unchanged. The questions come from Codex's `read-only` mode, which lets it read but asks before edits and network. A denial should end in a clear message, not a crash.
- **Record:** the number of questions per step and what each one asks. Record whether submitting the result (the `submit_output` tool on the `agentflows` MCP server) raises a question too: the Codex research (#113) left that open. The step's transcript shows a `codex resume <id>` line. Run it: does it open the same Codex thread? (#116 checks that the ACP session id is the thread id.)

#### D3. Permission question and resume on a Codex step

- **Goal:** a permission question on a Codex step can be answered, and the run survives its runner dying while a question is open.
- **Steps:** save this personal flow as `$AGENTFLOWS_HOME/flows/codex-probe.flow.json` (the wizard writes it):

  ```json
  {
    "format": "agentflows/v1",
    "id": "codex-probe",
    "name": "Codex permission probe",
    "version": 1,
    "description": "One agent step that has to ask twice: a file write in the project, then network. QA only.",
    "inputs": [{ "id": "project", "required": true }],
    "project": "{{input.project}}",
    "start": ["probe"],
    "nodes": [
      { "id": "probe", "kind": "agent", "name": "Write, then fetch", "position": { "x": 0, "y": 0 },
        "prompt": "QA probe. Do these two things in order, then submit.\n\n1. Create the file qa-codex-probe.txt in the project folder, holding the one line: written by the agent.\n2. Run: curl -sI https://example.com and keep its first line.\n\nIf either is refused or blocked, don't try another way: say which one and go on. Take the done exit. Your message has two lines: `write: <done | refused: why>` and `network: <first line | refused: why>`.",
        "exits": [{ "id": "done", "name": "Done" }] },
      { "id": "ok", "kind": "end", "name": "Probed", "position": { "x": 300, "y": 0 } }
    ],
    "edges": [{ "from": "probe", "exit": "done", "to": "ok" }]
  }
  ```

  ```sh
  cd ~/qa/playground
  agentflows start codex-probe --agent codex --input project=$PWD
  # approve the write question, deny the network one (canvas, or: agentflows answer <run> probe/permission-<n> deny)
  rm -f qa-codex-probe.txt
  agentflows start codex-probe --agent codex --input project=$PWD
  # at the first question, don't answer: kill the runner (pkill -f " run <run>"), then:
  agentflows run <run>
  rm -f qa-codex-probe.txt
  ```
  The file is local and untracked; nothing leaves the machine except the `curl` you deny.
- **Expected:** part 1 ends at `ok`, `qa-codex-probe.txt` exists, and the message says the network was refused. In part 2, the resumed run brings the step back, by session resume or by redoing it, and it asks again as a new `probe/permission-<n>`. The run ends at `ok` once you answer. No question stays open with nothing behind it, and no `codex-acp` process is left afterwards.
- **Record:** the questions' text, whether the step was resumed or redone, what happened to the question that was open when the runner died, and any leftover process (`ps aux | grep -E "codex-acp|codex app-server"`).

### A. GitHub Enterprise with Copilot

Use the GHE clone, with `GH_HOST` unset: `gh` takes the host from the clone's remote. Run every agent step on Copilot: `--agent copilot`.

#### A1. Copilot agent on a GHE account

- **Goal:** `copilot --acp` opens a session for a GHE-licensed user and lists its models.
- **Steps:**
  ```sh
  agentflows agents --agents copilot
  agentflows check --runner --agent copilot
  ```
- **Expected:** `copilot` is found, a session opens, and models and modes are listed, including `allow_all` (used for `approval-required`). If the GHE account has a narrower model list, `check --runner` names the steps whose model isn't offered.
- **Record:** the model list, compared with the built-in flows' Copilot models (`gpt-6.1-terra`, `gpt-6-luna`). Record any sign-in error text, and whether it says it's about GHE.

#### A2. `init` on a GHE repo

- **Goal:** `init` infers GitHub Issues for a GHE remote (#209).
- **Steps:**
  ```sh
  cd ~/qa/ghe && agentflows init
  cat .agentflows/project.json
  agentflows init --yes                        # on a fresh copy: what does it pick by itself?
  ```
- **Expected:** `gh` is logged in to `<ghe-host>`, so `init` suggests `github` and asks only for the tracker: it writes `github` with `https://<ghe-host>/<owner>/<ghe-test-repo>` as the tracker, and `code` from the remote. `--yes` picks the same. If `gh` isn't logged in to the host, `init` says so, names `gh auth login --hostname <ghe-host>`, and asks.
- **Record:** the questions, the file, and whether the editor's Defaults dialog shows the GHE link right.

#### A3. Local diff review on Copilot

- **Goal:** the host-neutral path works on GHE with Copilot.
- **Steps:**
  ```sh
  cd ~/qa/ghe                                  # with an uncommitted change
  agentflows start two-axis-review --input project=$PWD --agent copilot
  ```
- **Expected:** the same as B1. The local diff doesn't touch the host. The permission questions come from Copilot's `allow_all: off`.
- **Record:** the same as B1, plus any difference from Claude in how Copilot submits `{exit, message}` (correction prompts in the transcript).

#### A4. GHE PR review through `gh`

- **Goal:** the `gh`-based PR read works on GHE, with `GH_HOST` unset.
- **Steps:**
  ```sh
  agentflows start pr-review --input project=$PWD --input pr=<n> --agent copilot
  agentflows start pr-review --input project=$PWD --input pr=https://<ghe-host>/<owner>/<ghe-test-repo>/pull/<n> --agent copilot
  ```
  Also start it from the canvas's Start dialog with the link.
- **Expected:** the `change` step runs `gh pr view "$pr"` in the clone, and both forms work. For the bare number, `gh` takes the GHE host from the clone's remote; for the link, from the link itself, so the remote isn't involved. If `gh` uses github.com instead, `change` exits non-zero and takes its `fail` exit, which has no wire, so the run stops before any agent step. `gh`'s error is in the command output. A silent pass with an empty diff would be a bug.
- **Record:** pass or fail for each form, and the `change` output. Record whether the Start dialog flags a repo mismatch for a GHE link.

#### A5. GHE issue as the ticket

- **Goal:** find out whether the ticket-reading prose reaches a GHE issue.
- **Steps:** with the `project.json` from A2:
  ```sh
  agentflows start ticket-to-fix --input project=$PWD --input ticket=<issue n> --agent copilot
  ```
  At `decide`, answer "drop".
- **Expected (not built):** the prompt tells the agent the trusted read, `gh api graphql --hostname <host>` with the host taken from `tickets.url` (#219). Whether `gh` reaches the GHE host there decides the outcome. Either `triage` summarizes the real issue, or it ends at `needs-info` and says it couldn't read it. Made-up ticket content is a bug.
- **Record:** the exact `gh` command in the transcript, whether the agent fell back to another way to read it (and which), and the ending.

#### A6. Morning digest on GHE

- **Goal:** the PR half works; the Azure half fails clearly.
- **Steps:**
  ```sh
  agentflows start morning-digest --input project=$PWD --input me=<your GHE login> --agent copilot
  ```
- **Expected:** `prs` lists the open GHE PRs through `gh pr list`. `board` and `bugs` have no Azure here and should say so, not invent items. The digest still comes out, and `choose` asks for a focus.
- **Record:** what `board` and `bugs` say, and whether the digest marks them as unavailable.

#### A7. Implement chain on GHE, to the ship question

- **Goal:** the worktree flow works with a GHE origin.
- **Steps:** as B4, in `~/qa/ghe`, with `--agent copilot`, a GHE issue as the ticket, and "reject" at `approve-ship`.
- **Expected:** the worktree is made from `git fetch origin` and `origin/HEAD` of the GHE remote. The run ends at `rejected` with nothing pushed.
- **Record:** the same as B4, and whether `origin/HEAD` was missing in the fresh clone. If it was, record the error text.

### C. Bitbucket

Use the Bitbucket clone. Use `--agent claude` unless noted.

#### C1. Local diff review and sim on Bitbucket

- **Goal:** what doesn't touch the host works on a Bitbucket repo.
- **Steps:**
  ```sh
  cd ~/qa/bb                                    # with an uncommitted change
  agentflows sim two-axis-review --input project=$PWD
  agentflows sim implement-chain --input project=$PWD --input ticket=./ticket.md   # write a small ticket.md first
  agentflows start two-axis-review --input project=$PWD --agent claude
  ```
- **Expected:** both sims end normally. The real review ends at `clean` or `findings`. Nothing reaches Bitbucket.
- **Record:** the endings, and any step that tried to call `gh` (it shouldn't, with no `pr`).

#### C2. `init` on a Bitbucket repo

- **Goal:** `init` gives a sane result for an unknown host.
- **Steps:**
  ```sh
  agentflows init
  cat .agentflows/project.json
  ```
  If the clone is over ssh, also check the `code` link it derived.
- **Expected:** `code` is `https://bitbucket.org/<workspace>/<repo>`, and the tracker is asked. The only choices are `none`, `azure` and `github`, so pick `none`. There's no Jira or Bitbucket choice: record it as a gap.
- **Record:** the questions and the file, and whether the code link opens the repo in a browser.

#### C3. Bitbucket PR review fails clearly

- **Goal:** an unsupported PR fails loudly and early, not after spending tokens.
- **Steps:**
  ```sh
  agentflows start pr-review --input project=$PWD --input pr=https://bitbucket.org/<workspace>/<repo>/pull-requests/<n> --agent claude
  agentflows start pr-review --input project=$PWD --input pr=<n> --agent claude
  ```
- **Expected:** the link fails in `change` with `pr is not a PR number or link: ...` (exit 2). The bare number gets past the regex, and `gh pr view` then fails because no remote is a GitHub host; `gh`'s error should be in the command output. Either way `change` takes `fail`, which has no wire, so the run stops without reaching an ending and no agent step runs.
- **Record:** the exact messages, and whether they tell a Bitbucket user that Bitbucket isn't supported, or only that the input is wrong. Record what the canvas and `start` show: a run that just ends with no ending and no visible reason is a gap.

#### C4. Bitbucket PR through the agent's own tools

- **Goal:** with no Flows support, an agent can still read a Bitbucket PR with its own MCP or CLI. This is the fallback until Bitbucket is built.
- **Steps:** use `mcp-probe` from B6:
  ```sh
  agentflows start mcp-probe --agent claude --input project=$PWD \
    --input ask="Read Bitbucket pull request <link> (title, description and diff) with the Atlassian MCP server, then review the diff in three bullets."
  ```
  If you have `twg` and no MCP, change the probe's prompt to allow `twg` and record that.
- **Expected:** with Rovo MCP and a linked workspace, it ends at `ok` with the PR's real title and diff. Without them, it ends at `no-mcp`.
- **Record:** which route worked, the permission questions, and any Atlassian admin setting that was needed.

#### C5. Jira key as the ticket

- **Goal:** a non-numeric ticket isn't guessed at.
- **Steps:**
  ```sh
  agentflows start ticket-to-fix --input project=$PWD --input ticket=<KEY-123> --agent claude
  ```
  Run it once with the Atlassian MCP server present, and once without it (`claude mcp remove`, or a Claude Code config without it). Answer "drop" at `decide`, if it gets there.
- **Expected:** the prompt says "any other host: do not guess", so without MCP it ends at `needs-info`. With MCP, the agent may read the Jira issue anyway. Record which it does, because the prose doesn't cover it.
- **Record:** the ending each time, and whether the content is real.

#### C6. Morning digest on Bitbucket

- **Goal:** a flow that assumes GitHub and Azure fails visibly on Bitbucket.
- **Steps:**
  ```sh
  agentflows start morning-digest --input project=$PWD --input me=<you> --agent claude
  ```
- **Expected:** `prs` fails at `gh pr list` and says so. `board` and `bugs` say there's no Azure. The digest says it has nothing, not made-up PRs.
- **Record:** each step's message, and whether any step invented data.

## 3. Results

Fill in one row per run. Status: **pass**, **fail**, **gap** (works as designed, but a missing feature), **blocked** (couldn't run it), or **skip**.

| # | Scenario | Agent | Version | Status | Run id | Notes and gap ref |
| --- | --- | --- | --- | --- | --- | --- |
| 0.1 | npx serve and sim | — | | | | |
| 0.2 | agents and check | — | | | | |
| 0.3 | live-smoke | — | | | | |
| 0.4 | init on playground | — | | | | |
| B1 | local review | claude | | | | |
| B2 | PR review, playground | claude | | | | |
| B3 | substitution | claude | | | | |
| B4 | implement chain | claude | | | | |
| B5 | crash and resume | claude | | | | |
| B6 | own MCP server | claude | | | | |
| B6 | own MCP server | copilot | | | | |
| B7 | unattended, approval-required | claude | | | | |
| D1 | Codex sign-in and detection | codex | | | | |
| D2 | local review | codex | | | | |
| D3 | permission question and resume | codex | | | | |
| A1 | Copilot on GHE | copilot | | | | |
| A2 | init on GHE | — | | | | |
| A3 | local review | copilot | | | | |
| A4 | GHE PR review | copilot | | | | |
| A5 | GHE issue as ticket | copilot | | | | |
| A6 | morning digest | copilot | | | | |
| A7 | implement chain | copilot | | | | |
| C1 | local review and sim | claude | | | | |
| C2 | init on Bitbucket | — | | | | |
| C3 | Bitbucket PR fails clearly | claude | | | | |
| C4 | Bitbucket PR via MCP | claude | | | | |
| C5 | Jira key as ticket | claude | | | | |
| C6 | morning digest | claude | | | | |

Machine: `agentflows-studio` ______, OS and version ______, Node ______, npm ______, `claude-agent-acp` ______, `codex-acp` ______, Codex sign-in ______, Copilot CLI ______, gh ______, GHE version ______.

## 4. Gaps to turn into tickets

Known before the run: these are expected, and the scenarios confirm them and add details. Add a row for each new gap found. Each ticket gets a milestone and the roadmap project, and attaches the run folder's `log.jsonl` and the step transcripts.

| Gap | Seen in | Known before? | Notes |
| --- | --- | --- | --- |
| On 0.4.0 and older from npm, every agent step with a result fails: the `submit_output` server path points at an unshipped `.ts` file | B1, B2 (first run) | yes | #174, fix planned for 0.4.1 |
| GHE hosts: `init` infers the tracker only when `gh` is logged in to the host, and the flows take the host from the remote, `tickets.url` or the link, not `GH_HOST` | A2, A4, A5 | yes, fixed in #209 | `src/init.ts` `detect`; check it on a real GHE host |
| `gh api graphql --hostname <host>` (the trusted read, #219) on a GHE host | A5 | likely | depends on what A5 shows |
| Bitbucket PR links are refused by `change`, and the message doesn't say that Bitbucket is unsupported | C3 | yes | `flows/two-axis-review.flow.json` `change` step |
| A bare PR number on a non-GitHub repo reaches `gh` and fails with `gh`'s message | C3 | yes | check the input against the host first |
| No Jira or Bitbucket tracker kind in `init`, `project.json` or the Defaults dialog | C2, C5 | yes | research note: platform table plus `agentflows ticket` and `agentflows pr` |
| Ticket parsers know only digits, `#n` and `AB#n`; a Jira key goes to `needs-info` | C5 | yes | `ticketId` in `src/run-about.ts` |
| `morning-digest` assumes `gh` for PRs and `az boards` for the board and bugs | A6, C6 | yes | |
| Read-only prompts say "GitHub or Azure", not the code host or tracker | all C | yes | the prompts' wording |
| Bitbucket over ssh: is the derived `code` link right? | C2 | check | `remoteLink` in `src/home.ts` |
| MCP servers over ACP: does the session load the same servers as an interactive session? | B6 | unknown | |
| An MCP sign-in that has expired: clear failure, or a hang until the timeout? | B6 | unknown | |
| Do MCP tool calls raise permission questions, and do they name the tool? | B6, C4 | unknown | |
| Unattended runs wait at permission questions; is it visible enough? | B7 | expected | |
| No sign-in check for any agent: a signed-out Codex shows only as a failed session | D1 | yes | Codex research (#113) §4: ACP `auth/status` |
| Codex in `read-only`: does `submit_output` raise a permission question on every step? | D2 | unknown | #116 |
| Is the ACP session id the Codex thread id (`codex resume <id>` in the transcript)? | D2 | unknown | #116; `web/src/transcript.ts` |
| A Codex step resumed after the runner died with a question open | D3 | unknown | #116's `kill -9` cell |
| | | | |
| | | | |
