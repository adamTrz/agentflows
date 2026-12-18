# Reference

## CLI commands

`agentflows --help` lists every command with the details.

```
agentflows init [--yes] [--tickets <kind>[=<url>]] [--code <url>] [--agents id,...]
agentflows agents [--agents id,...]
agentflows flows [--json]
agentflows check [flow] [--runner [--agents id,...] [--agent id [--model m]]]
agentflows start <flow> [--input k=v ...] [--agents id,...] [--agent id [--model m]] [--trust] [--brief <file|-> [--origin <app>[:<id>]]] [--detach]
agentflows sim <flow> [--input k=v ...] [--trust] [--brief <file|-> [--origin <app>[:<id>]]] [--detach]
agentflows sim save <run> [--out file] [--force]
agentflows copy <flow> --as <id> [--yes]
agentflows export <flow> [--out file] [--force] [--yes]
agentflows import <file> [--to personal|project] [--as <id>] [--yes]
agentflows answer <run> <step> <choice> [reason]
agentflows run <run> [--runs dir]
agentflows doctor [folder ...] [--agents id,...] [--yes]
agentflows serve [--port 4747] [--skip-doctor]
agentflows wait <run> [--port 4747]
agentflows facts <run> [--json]
agentflows usage --json [--range 7d|30d|90d|all] [--by day|week|month] [--project <folder>] [--port 4747]
agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]
agentflows report [run] [--what <text>] [--kind agentflows|flow|agent] [--logs] [--copy]
agentflows checks <pr|branch> [--project <folder>] [--wait --timeout <dur> [--interval <dur>]]
agentflows compile <flow> [--out file] [--force] [--trust]
agentflows install <flow> [--force] [--trust] [--port 4747]
```

| Command | Does |
|---|---|
| `init` | Sets the repo up as a project: asks for the ticket tracker and says what it needs, writes `.agentflows/project.json`, adds the repo to the known projects, and names what the tracker still lacks ([Use Flows in your repo](your-repo.md)). Then it offers to install the skills the flows declare that each agent lacks ([Skills a flow relies on](readiness.md#skills-a-flow-relies-on)) |
| `agents` | Detects the agents: the command is found, a session opens (no prompt is sent), and their models and modes are listed |
| `flows` | Lists the flows you can start here, with their layer, description and inputs, and marks the ones `check` finds not ready. `--json` prints the same for an agent, as the [hand-off skill](hand-off.md) reads it |
| `check` | Validation and readiness for one or all flows, with their layer, and a warning for each declared skill a step's agent lacks. `--runner` also checks each step against its agent here |
| `start` | Runs a flow on the Flows runner and waits until it ends or pauses. Ctrl-C cancels it. It exits 1 unless the run completed |
| `sim` | Runs a flow in the simulator |
| `--brief`, `--origin`, `--detach` (on `start` and `sim`) | Start with a hand-off brief from an agent conversation, read from a file or from stdin (`-`), never an argument. `--origin <app>[:<sessionId>]` names the conversation; `--detach` prints the run id and its page and exits while the run goes on ([Hand off to a flow](hand-off.md)) |
| `sim save` | Writes a finished run's agent answers, its subflows' included, as the flow's sim script (`.agentflows/sims/<flow>.sim.json` for a project flow, else `--out`). Each failed attempt the run retried or took the failed exit after becomes a `fail` answer. An attempt that paused the run is saved as the answer its resume finished with |
| `copy`, `export`, `import` | Share a flow: copy a personal or built-in flow into the project under a new id, write a flow to one file, or read one in. Each lists the skills teammates won't have ([Share a flow](your-repo.md#share-a-flow)) |
| `answer` | Answers a waiting Human step |
| `run` | Runs or resumes one run (the server starts it too) |
| `doctor` | Checks the machine: Node 24 or newer, each agent's command on PATH, and the other things `serve` needs. The project `serve` opens must have run `init`, and its ticket tracker must have what it needs: `gh` signed in for GitHub Issues, `AZURE_DEVOPS_EXT_PAT` and the project link for Azure Boards. Starting from a git repo that isn't a project only warns. Each failure names its fix. A data folder, runs root or worktrees root that group or other users can open only warns, with the `chmod 700 <path>` to run. An agent that lacks a declared skill warns too, and doctor offers the install command, as `init` does; `--yes` only prints it |
| `serve` | The editor and run canvas on `http://127.0.0.1:<port>`. It runs `doctor` first and stops on a failure, unless `--skip-doctor` |
| `wait` | Blocks until a run ends, pauses, is stuck or needs you, then prints its summary |
| `facts` | Prints what happened in a Flows runner run, its subflow runs included, read from the run folders in the data folder, so it needs no running serve. It shows how the run ended and the time in all, plus how long agents worked, waited for an agent slot and waited on a person. It also shows tokens in and out and their cost, when every step reported one. Each of these, when it happened, is named with its step: nodes that ran more than once, failed attempts, correction prompts sent to an agent, rejects (Human answers the flow asks a reason for) with their reasons, permission questions with the kind of tool asked for, and the model each step asked for and the one the agent reported. `--json` prints all of it per step, for a script or an agent ([The facts JSON](#the-facts-json)). It finds the run in the `--root` data folder, the one serve uses; `--runs` isn't taken. It doesn't read T3 runs, whose record is in T3 |
| `usage --json` | Prints the [Usage page](running.md#what-each-flow-costs-the-usage-page)'s history from the running server as JSON: runs, agent time, tokens in and out, and cost per day, week or month, by agent and by model. It covers the last 30 days by day, unless `--range` (`7d`, `30d`, `90d`, `all`) or `--by` (`day`, `week`, `month`) says otherwise: `90d` groups by week and `all` by month. It counts every project's runs, or only those of `--project`, which must be an existing folder; a worktree counts as its main checkout. The JSON starts with `"version": 1`, which goes up only when its shape changes in a way that breaks a reader. A cost is only what an agent reported; `unpriced` counts the runs with a step that reported none, and nothing is estimated |
| `handoff` | macOS only. Continues a finished top-level run in a new conversation in T3 Code, Claude or the GitHub Copilot app. Prints the brief and asks `y/N`. `--to` picks the app (else the one the run was started from, else the first available), `--edit` opens the brief in `$VISUAL` or `$EDITOR` first, and `--yes` skips the question, which it needs with no terminal or with `CI` set. Each hand-off is added to `runs/<run>/handoffs.json` ([Continue a run in another app](continue.md)) |
| `report` | Prints a scrubbed problem report for adamTrz/agentflows and a link to GitHub's issue form, filled in, and opens the link in a browser when there is one. You check it and submit it on GitHub; nothing is sent until you do. With a run: its engine, agents, flow, failed step, error and declared skills; without one, version and OS only. `--what` says what happened (asked on a terminal), `--kind` is `agentflows` (default), `flow` (only for a flow agentflows ships) or `agent`, `--logs` adds the scrubbed ends of the logs, and `--copy` (macOS) copies the logs when they don't fit in the link, else the whole report ([Report a problem](report.md)) |
| `checks` | Reads a PR's or branch's CI checks on GitHub: passing, failing, pending or none. `--wait` polls until they settle or the timeout runs out. It exits 0 passing, 1 failing, 2 pending, 3 none or an error, 4 timed out, and 130 cancelled. The `ci-gate` flow wraps it as a subflow |
| `compile`, `install` | T3 only: see [T3 Code](#t3-code-optional) |

Global flags:

- `--root <folder>`: the data folder. `install`, `wait` and `usage` talk to the running server with the API token it wrote there (`server.token`), so give them the `--root` serve uses.
- `--project <folder>`: the repo to use. Without it, commands use the repo you run them in, when it has a committed `.agentflows/`. `usage` is the exception: without `--project` it counts every project's runs.
- `--trust` (on `sim`, `start`, `install` and `compile --out`): trust the project's flow and sim files without being asked ([Use Flows in your repo](your-repo.md)). With no terminal, or with `CI` set, these commands stop at an untrusted project unless you pass it.
- `--agents id,...`: use only these agents. `--agent id [--model m]`: run every step on one agent. With `--model`, every step runs on that model. Without it, a step whose model already names that agent keeps its model when the agent offers it, and every other step runs on the agent's default model. A step whose own model the agent doesn't offer falls back to the default and drops its effort setting. `start` prints a `fell back:` line for it, and the step's transcript says which model it fell back from. Either way, a step whose model names another agent drops its effort setting, and so does a step whose own model `--model` replaces. Before the run, a Copilot model is checked against the models Copilot lists. An unlisted `--model` stops the start. An unlisted model from the flow or `substitutions.json` falls back to Copilot's default. A Copilot that lists none takes any value.

### The facts JSON

`agentflows facts <run> --json` prints `{ "version": 1, "run": <facts>, "subflows": [<facts>, ...] }`. `subflows` holds every subflow run the run started, at any depth, depth first, each in the order it started.

`version` goes up only when the shape changes in a way that breaks a reader: a field renamed, removed, or given a new meaning. A new field doesn't change it, so a reader should ignore keys it doesn't know. Every time is in milliseconds; every timestamp is an ISO 8601 string in UTC. `null` means the run doesn't record it, as each field below says.

Each run's facts:

| Field | What it is |
| --- | --- |
| `runId`, `workflow` | The run's id and its flow's id |
| `status` | The run's status: `running`, `waiting`, `paused`, `completed`, `stopped` or `cancelled` |
| `ending` | How it ended, by `kind`. `end`: it reached the End node `node`. The End message isn't in the facts: it is the last agent's text, with its paths, and the run page shows it. `failed`: it paused or stopped on an error (`status`), in `step`, with `error`, scrubbed as `failedAttempts` errors are; either is `null` when the run doesn't say. `cancelled`: in `step` (`null` if no step was running), with the cancel's `reason`, the text the person gave, as typed (`null` without one). `open`: not ended yet, with its `status` |
| `startedAt`, `endedAt` | When it started and ended; `endedAt` is `null` while it is open |
| `durationMs` | Start to end, or to its last update while open |
| `time` | `agentMs`: agent steps' working time. `queuedMs`: time steps waited for an agent slot. `personMs`: time a person took, on Human steps and permission questions. Each adds up over steps, so with parallel branches it can be more than `durationMs` |
| `tokens` | `input`, `output` and `total` tokens over the run. `null` when no step reported usage (as on sim runs). `cost` is `{ amount, currency }`, an agent-reported cost only, nothing estimated; it is `null` unless every step that reached an agent reported a cost, in the same currency |
| `visits` | Each node that ran, in the order first reached: `node`, `count` (above 1 is a loop) and `steps`, the step name of each visit (`draft`, `draft#2`) |
| `failedAttempts`, `corrections`, `rejects`, `permissions`, `models` | Every step's entries of the same name (below), gathered. `corrections` lists `{ step, count }` for the steps that had any |
| `steps` | One entry per visit, in the order they started (below). A subflow's steps are in its own run |

Each entry of `steps`:

| Field | What it is |
| --- | --- |
| `step`, `node`, `visit` | The visit's step name (`draft#2`), its node and which visit it was (2) |
| `kind` | `agent`, `ask` (a Human step) or `step` (anything else: a command, a condition, a subflow, an End node) |
| `status` | `running`, `completed` or `failed`: the last attempt's |
| `exit` | The last attempt's exit: an agent's exit, a Human step's choice, a command's exit code, or the exit a condition picked. `null` while it runs, when it failed without one, and on every End node, whose result is its message |
| `reason` | A Human step's reason: the person's text as typed, not scrubbed or cut. `null` when none was given or it isn't a Human step |
| `rejected` | `true` when a Human step was answered with a choice the flow marks `requireReason`, its mark of a reject. Any other answer, a routing one included, is `false`. `rejects` lists these as `{ step, choice, reason }` |
| `attempts` | How many times it started, retries and reruns after a resume included |
| `failedAttempts` | `{ step, attempt, error }` for each attempt that failed. `step` is the attempt's step name (`build/attempt-2`). `error` is the error's first line, scrubbed as a [problem report](report.md) is: the home folder, the run's project folder, its repo's `owner/name` and links, the run's input values, secret-looking environment values and anything shaped like a key or token are taken out. Any other absolute path, quoted path or `file://` link becomes `<path>`; an unquoted path whose folder names hold spaces goes whole, but a file name with a space keeps its last word. It is cut at 500 characters. `null` when there was none. A cancel isn't a failure |
| `corrections` | Prompts sent to the agent after the first in a session, because its turn ended with no result or one that didn't fit |
| `permissions` | `{ step, tool, allowed, by, waitedMs }` for each permission question. `step` is the question's own step when a person was asked (`build/permission-1`), else the attempt's. `tool` is the kind of tool call the agent named, one of ACP's: `read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode` or `other` (any other kind an agent sends is `other`); `null` when it named none; the call itself is left out, since it holds commands and paths. `by` is who answered: `person`, the runtime mode that approved it, `agentflows` for the runner's own tools, `own-folders` for a read or search inside the step's folder or the run's own files folder, or `approved-for-step` for a request like one a person approved for this step. A question nobody answered (a cancel, or a runner that stopped, left it open) has `allowed`, `by` and `waitedMs` all `null`. `waitedMs` is the time a person took to answer, `null` when no person answered. A denied permission isn't in `rejects` |
| `workMs`, `queuedMs`, `personMs` | The step's working time with the queue and waits on a person taken out (`0` on a Human step), its wait for an agent slot, and the time a person took |
| `tokens` | As the run's, for this step's attempts; `null` when none reported usage |
| `models` | `{ step, agent, requested, reported, substitution, options, dropped }` for each attempt of an agent step on a real agent: the agent, the model asked for (`null` for the agent's default) and the one the agent reported, in the agent's own words, scrubbed and cut as an error is, a substitution `{ from, to }` or `null`, the flow's options it took `{ id, value }` and the ones it dropped `{ id, value, why }`, `why` scrubbed and cut as an error is |
| `childRun` | The run a subflow step started, else `null` |

## Built-in flows

Every flow below ships with the package, as a `built-in` card on the home page. Open one in the editor to read its steps, or save a copy to change it.

| Flow | What it does |
|---|---|
| `implement-chain` | An agreed ticket or plan in, reviewed code and draft PR text out. Asks before building and before any commit. |
| `ticket-to-fix` | A clear ticket in, a fix out: quick triage, you choose fix or drop, then `implement-chain` as a subflow. |
| `investigate-and-decide` | An unclear ticket or problem in, a decision log and plan out. Use it before you know what to build. |
| `two-axis-review` | Reviews a change on standards and on spec: a PR given in `pr`, or the local diff against `base`. Also runs inside `pr-review` and `implement-chain`. |
| `pr-review` | Reviews one pull request. Read only; posts nothing. |
| `babysit-ci` | Works a PR with failing CI to green, at most 3 rounds, asking "Push this fix?" before each push. See [Fix failing CI](running.md#fix-failing-ci-babysit-ci). |
| `ci-gate` | Waits for a PR's or branch's CI and ends Pass, Fail or Timeout. A subflow to drop into your own flows. Read only. |
| `verify-ticket` | Checks a work item against its PR, in code and on a simulator. Read only. |
| `morning-digest` | PRs, board and bugs in one digest, then you pick the day's focus. Read only. |
| `live-smoke` | Tests the runner with commands only: no agents, no tokens. For flow development. |

## The data folder

Everything Flows writes goes to one folder: `--root <folder>`, else `AGENTFLOWS_HOME`, else `~/.agentflows`.

```text
~/.agentflows/
  config.json          # picked project, known projects, projectDirs, runtimeMode, skills.declined, trustedProjects
  flows/               # your personal flows, <id>.flow.json
  runs/                # one folder per run
  agents.json          # agent overrides (optional)
  substitutions.json   # model substitutions (optional)
  server.token         # the API token serve writes on each start (0600)
```

`config.json` fields you may set by hand:

- `projectDirs`: folders whose git repos the project picker lists. The default is `["~/Documents/GitHub"]`.
- `runtimeMode`: the mode of agent steps that set none (`approval-required` by default).
- `skills.declined`: the agents you said no to when `init` or `doctor` offered to install skills. Remove an id to be asked again.

`trustedProjects` holds the hashes of the project files you trusted; the trust prompt writes it, so don't edit it by hand.

Flow worktrees go to `AGENTFLOWS_WORKTREES`, else `~/.agentflows/worktrees`, whatever the root.

A run folder, `runs/<id>/`, holds `start.json` (what it started with), `workflow.ts` (the flow as compiled when it started; resuming uses this, never the current file), `run.json` (the run and its steps), `log.jsonl` (one event per line), `steps/<step>.jsonl` (transcripts), `answers/`, `runner.log`, `lock` while a runner holds it, `cancel.json` once it was cancelled, and `handoffs.json` once the run was handed off ([Continue a run in another app](continue.md)). `runs/started-from.json` notes which runs the Copilot app extension started.

## `agents.json`

It adds agents or overrides fields of the defaults, per id. A field it sets replaces the default's:

| Id | Default command | Aliases (the `instanceId` flows use) |
|---|---|---|
| `claude` | `claude-agent-acp` | `claudeAgent` |
| `copilot` | `copilot --acp` | `acpRegistry_github_copilot` |
| `codex` | `codex-acp` | |

```json
{
  "claude": { "command": ["/opt/tools/claude-agent-acp"] },
  "myagent": { "command": ["my-acp-agent", "--stdio"], "aliases": ["myInstance"], "modelArg": "--model" }
}
```

| Field | Is |
|---|---|
| `command` | The command and its arguments, as a list of strings |
| `aliases` | Other ids that flows' models may name |
| `modelArg` | For an agent that doesn't list models over ACP: the flag that sets the model |
| `env` | Extra environment variables, names to strings |
| `modes` | Runtime modes to the agent's own session option, such as `{ "approval-required": { "option": "mode", "value": "default" } }` |
| `skills` | Skill folders the agent reads |
| `cancelGrace` | Milliseconds to wait after a cancel before stopping the agent |

### An agent's environment

Agents the runner starts don't get the server's whole environment. They get `PATH`, `HOME`, `LANG`, `TERM`, `LC_*`, and the few more the supported agents need to run and sign in, such as `SHELL`, `TMPDIR`, proxies and company CAs; [src/runner/agent-env.ts](https://github.com/adamTrz/agentflows/blob/main/src/runner/agent-env.ts) lists them and says why each is there. Tokens and keys in your shell's environment, such as `GH_TOKEN`, `ANTHROPIC_API_KEY` or `AWS_*`, stay out, so a prompt-injected step can't read them there. That doesn't wall off every sign-in: agents keep `HOME`, and on Linux the session bus to the keyring, so a tool signed in through a file in your home folder or the system keychain or keyring, such as `gh`, still works in an agent step. The tools an agent runs, such as a step's tests, get the same environment, so a build that needs `JAVA_HOME` or `SSH_AUTH_SOCK` needs it passed too. `command` steps still get the whole environment, since flow commands such as `gh` use its tokens, except `AZURE_DEVOPS_EXT_PAT`: a run gets it only when the project in its `project` input tracks tickets in Azure Boards. A run with no `project` input, a flow that names its project through another input, or a `project.json` that is missing or can't be read loses the token. An agent whose `env` in `agents.json` names the token still gets it. To pass an agent one more variable, add it to that agent's `env`:

```json
{ "claude": { "env": { "ANTHROPIC_API_KEY": "sk-ant-..." } } }
```

`env` replaces the default's `env`, so for Codex keep `"DISABLE_MCP_CONFIG_FILTERING": "true"` beside yours. When an agent exits while its session opens, or fails a turn with an error that sounds like a sign-in, the step's error names the withheld variables that look like tokens or keys, without their values. A server started without `PATH` or `HOME` (a LaunchAgent, systemd unit or cron job) gives agents a default `PATH` and your home folder.

## `substitutions.json`

It maps a model a flow names to what runs it here:

```json
{ "claudeAgent/claude-fable-5-2": "claude/opus", "acpRegistry_github_copilot/gpt-6.1-terra": "claude" }
```

The key is the flow's `<instanceId>/<model>`. The value is `<agent>`, which uses that agent's default model, or `<agent>/<model>`. The map applies to every flow. The Start dialog writes it when you answer its question, and `check --runner` names the line to add. See [Readiness and substitutions](readiness.md#a-model-you-dont-have-substitutions).

## Block types

A flow is one JSON file, `<id>.flow.json`, with the format `agentflows/v1`. The full spec is in [SPEC.md](https://github.com/adamTrz/agentflows/blob/main/SPEC.md#3-flow-model-format-agentflowsv1).

| Kind | Fields | Exits | Does |
| --- | --- | --- | --- |
| `agent` | `prompt`, `exits[]`, `model?`, `interactionMode?` (`default` or `plan`; `plan` applies on T3 only), `runtimeMode?`, `workspace?` (`root`, or `worktree` with `baseRef` and `startFromOrigin?`), `continueThreadOf?`, `timeout?`, `retries?`, `retryDelay?`, `skills?` | its `exits`, plus `failed` when wired | Runs one agent turn, which must finish with `{exit, message}` |
| `human` | `title`, `choices[]` (each `{id, name, description?, requireReason?}`), `timeout?` | its `choices`, plus `timeout` when the step sets `timeout` (unwired, a timeout stops the run) | Asks a person; the run waits |
| `command` | `command`, `cwd?`, `timeout?`, `retries?`, `retryDelay?`, `passMessage?` | `pass`, `fail` | Runs a shell command; exit code 0 is `pass` |
| `condition` | `rules[]` (each `{exit, name, fromVisit?, matches?}`) | rule exits, then `otherwise` | Picks an exit by visit count or by a regex on the message |
| `join` | none | `output` | Waits for every source, then passes their messages on together |
| `subflow` | `flow` (another flow's id), `inputs?` (child input id to template, such as `{"ticket": "{{input.issue}}"}`; [Run a flow](running.md#start-a-run)) | the child flow's end node ids | Runs another flow as a child run |
| `end` | `description?` | none | Ends the run with `{ending, message}` |

`skills` lists the skill names a step's prompt relies on, such as `["pr"]`. The flow can list them too, for every agent step. A missing skill only warns ([Skills a flow relies on](readiness.md#skills-a-flow-relies-on)).

Runtime modes are `full-access`, `auto`, `auto-accept-edits` and `approval-required`. An agent timeout defaults to 45 minutes and a command timeout to 30.

`retries` (0 to 10) gives an agent or command step that many more attempts, `retryDelay` (such as `"30 seconds"`) apart. A duration in a flow, for `timeout` or `retryDelay`, is a number, a space and a unit (`second`, `minute`, `hour`, `day` or `week`, optionally plural): `"25 minutes"`, not `"25m"`. After an agent step's last attempt fails, it takes its `failed` exit if that is wired; otherwise the run pauses. The inspector sets them for an agent step; for a command step, set them in the flow file. They run on the Flows runner, the simulator and T3. An older T3, one without `agent.try`, still pauses the run when an agent attempt fails, so there an agent's retries and `failed` exit don't take effect; command retries are unaffected.

### Templates

In `prompt`, `title`, `command`, `cwd` and `project`:

| Template | Is |
|---|---|
| `{{input.<id>}}` | A run input |
| `{{message}}` | The incoming message |
| `{{nodes.<id>.message}}`, `{{nodes.<id>.exit}}` | That step's latest output and exit |
| `{{<any of these>\|sh}}` | The value as one single-quoted shell word, for a command that must not run what it's given |
| `{{<any of these>\|raw}}` | The value as is |

In `command` and `cwd`, every template must carry `|sh` or `|raw`; a bare one is a readiness error, so a flow says on purpose when it runs a value as shell code.

A command step on the Flows runner gets `AGENTFLOWS_RUN_FILES`, the run's own files folder (`runs/<run>/files`, which may not exist yet). An agent step in `approval-required` mode reads files there without asking, so a command that leaves a file for a later agent step puts it there. On T3 it isn't set. A command step's message is its output, then a blank line, an `exit code <n>` line and `$ <command>`. By default it replaces the incoming message, so an agent after a command step doesn't see what the agent before it passed on. To hand that on, set `passMessage: true` on the command step (in the inspector, tick "pass the incoming message on after the result"): its message is then its own, a `---` line, and the incoming message (nothing is added when that is empty), as a Human step's reason is. Or quote it in the later prompt with `{{nodes.<id>.message}}`, where `<id>` is the earlier agent step. `passMessage` runs the same on the Flows runner, the simulator and T3. A condition after such a step also sees the passed-on message, so a rule matching `exit code 0` can match an earlier command's line; route on the step's own `pass` and `fail` exits where you can.

## T3 Code (optional)

Flows doesn't need T3 Code. To run flows in T3 instead:

1. Turn on Workflows in T3 (Settings, Labs, Workflows).
2. Point `T3CODE_WORKFLOWS` at that T3's workflows folder.
3. Set `AGENTFLOWS_T3_CLI` to the `t3` command, in the server's environment.

`check` reads T3's model caches from `T3CODE_HOME` (default `~/.t3`), and `handoff` reads T3's database there.

Then `agentflows install <flow>` installs a flow through the running server, and `agentflows compile <flow>` prints the generated workflow file. The server refuses to write into `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`. `install` and `compile --out` also refuse to replace a changed flow while T3 has open runs of it, because replacing it retires those runs. `--force` replaces it anyway. With T3 set up, the editor shows **Install in T3**, and the Start dialog offers **Run in T3**. To open the editor inside T3, ask an agent in a thread to open the link `serve` printed in T3's Browser panel. It needs the `#token=…` at its end, which changes on every start.
