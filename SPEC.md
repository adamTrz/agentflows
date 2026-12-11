# Flows: specification

This describes Flows as it is on `main` (npm package `agentflows-studio`, command `agentflows`). Decisions and their reasons are in [DECISIONS.md](DECISIONS.md) and [docs/v2/agent-agnostic/decisions.md](docs/v2/agent-agnostic/decisions.md); planned work is in GitHub issues.

## 1. What it is

Visual flows for coding agents. A flow is a graph of Agent, Human, Command, Condition, Join, Subflow and End blocks. You draw it in a browser editor, then run it:

- on the built-in **Flows runner**, with real agents over ACP (Claude Code, Copilot and Codex);
- in the **simulator**, where agents answer from a file and no tokens are spent;
- or, optionally, in **T3 Code**: the flow compiles to a T3 native workflow file.

Each run shows live on a read-only run canvas, where Human steps are answered.

## 2. Architecture

```
flows/*.flow.json ──(compile)──> workflow file ──> Flows runner (real agents over ACP, or the simulator)
       ^                              │                        │ run folder: start.json, run.json, log.jsonl
       │ edit                         └──> T3 Code (optional)  │
       │                                    t3 workflow ...    v
  agentflows serve (127.0.0.1:4747): editor, run list, run canvas (SSE), answers
```

- **Source of truth:** one JSON file per flow. Flows come from three layers: the built-in examples (`flows/` in the package), personal flows (`<data>/flows`) and the project's `.agentflows/flows`. On the same id, personal wins over built-in. A project flow cannot take a built-in or personal id: it is refused and listed with both files (#129, [docs/per-project.md](docs/per-project.md)).
- **Compiler** (`src/compiler/`): emits one self-contained workflow file per root flow, with its subflows bundled and the graph walker (`src/runtime/interpreter.ts`) inlined. The same file runs on the Flows runner and on T3.
- **Runner** (`src/runner/`): one detached process per run, which runs the compiled file against its own host. It is durable: a run resumes from its journal after a crash or restart.
- **Server and UI** (`src/server/`, `web/`): `agentflows serve` serves the editor and run canvas (React 19, @xyflow/react 12, elkjs for auto-arrange, built with Vite).
- **Data folder:** `AGENTFLOWS_HOME`, else `~/.agentflows`, or `--root <folder>`. It holds `config.json` (with `trustedProjects`, section 11), `flows/`, `runs/` (with `retries.json`, `projects.json` and `started-from.json` beside the run folders), `agents.json` and `substitutions.json`. Flow worktrees go to `AGENTFLOWS_WORKTREES` (default `~/.agentflows/worktrees`).
- **Project:** a repo with a committed `.agentflows/` folder: `project.json` (ticket tracker and repo link, written by `agentflows init`), `flows/` and `sims/`.

## 3. Flow model (format `agentflows/v1`)

Types: `src/model/flow.ts`. Example: `flows/implement-chain.flow.json`.

```ts
type Flow = {
  format: "agentflows/v1";
  id: string;              // [a-z][a-z0-9-]*; the T3 workflow name is flow-<id>
  name: string;
  version: number;         // T3 workflow version; raised on install when behavior changes
  description?: string;
  inputs: { id: string; description?: string; required?: boolean; default?: string }[];  // a required input with no value takes its default when Flows starts the run (CLI, run route) and in a subflow call; an empty default ("") counts as none. A run started directly on T3 still needs a value: the payload schema keeps it required
  project?: string;        // agent project folder; templates allowed ("{{input.project}}")
  worktree?: boolean;      // run in a fresh git worktree of project; subflows share it
  model?: { instanceId: string; model: string; options?: { id: string; value: string | boolean }[] };
  skills?: string[];       // skills every agent step relies on (3.1)
  start: string[];         // node ids that receive the flow input (several = parallel start)
  startPosition?: {x,y};   // editor only
  nodes: FlowNode[];       // every node may carry notes?
  edges: { from: string; exit: string; to: string }[];
};
```

**Inputs (#282, #317):** a run's inputs are text. A required input with no value, or an empty one, takes its `default` when Flows starts the run (`sim`, `start`, the Start dialog and the run route, `withDefaults` in `src/model/inputs.ts`); a required input still without a value refuses the run before anything is written, naming the `--input` flags it needs. An empty default (`""`) counts as none. An optional input with no value falls back to its default, else `""`. One given as `""` on the command line (`--input <id>=`) stays empty; the Start dialog and the run route drop blank values first, so there a blank optional input takes its default. A subflow gets only its caller's inputs, by id, plus `message` (and `worktree` when the run has one). A required subflow input the caller has no value for takes the subflow's default the same way; a flow whose caller doesn't declare a required subflow input with no default is refused at validation as `subflow_input_missing` (section 4). A run started by hand with `t3 workflow start` skips `withDefaults`, so there a required input always needs a value; the editor's Run in T3 goes through the run route and gets the defaults.

### 3.1 Node kinds

| Kind | Fields | Exits | Does |
| --- | --- | --- | --- |
| `agent` | `prompt`, `exits[]`, `model?`, `interactionMode?` (`default` or `plan`), `runtimeMode?`, `workspace?` (`root`, or `worktree` with `baseRef` and `startFromOrigin?`), `continueThreadOf?`, `timeout?`, `retries?`, `retryDelay?`, `skills?` | its `exits`, plus `failed` (taken only when wired) | runs one agent turn that must finish with `{exit, message}` |
| `human` | `title`, `choices[]` (each `{id, name, description?, requireReason?}`), `timeout?` | its `choices`, plus `timeout` when the node sets `timeout` (unwired, a timeout stops the run) | asks a person; the run waits |
| `command` | `command`, `cwd?`, `timeout?`, `retries?`, `retryDelay?` | `pass`, `fail` | runs a shell command; exit code 0 is `pass` |
| `condition` | `rules[]` (each `{exit, name, fromVisit?, matches?}`) | rule exits, then `otherwise` | picks an exit by visit count or message regex |
| `join` | none | `output` | waits for every source node, then passes on their combined messages |
| `subflow` | `flow` (another flow id) | the child flow's `end` node ids | runs another flow as a child run |
| `end` | `description?` | none | ends the run with `{ ending, message }` |

Runtime modes are `full-access`, `auto`, `auto-accept-edits` and `approval-required`. A node without one takes `runtimeMode` from `config.json` (when the run starts on the runner, when the flow is installed on T3), else `approval-required` (D14). A value outside the four is an error, never an approval. The Start dialog lists each agent step's mode and where it comes from.

`continueThreadOf: <node>` continues that node's latest thread or session. Pointing a node at itself keeps context across loop visits (the implement chain's Build does this, so fixes land in the same conversation); such a node may set its own model, modes and workspace, which apply on the first visit. A node that continues another node's thread may not.

**Skills (#45):** a flow's `skills` and an agent node's `skills` list the skills their prompts rely on. An agent step relies on its flow's skills plus its own node's (`stepSkills` in `src/model/flow.ts`); a node may repeat a flow skill, and only agent nodes take `skills`. A flow's `skills` apply to the agent steps in its own file only; a subflow declares its own. A name is a skill's name (lowercase letters, digits and dashes, up to 64), optionally after its plugin and a colon, as Claude names plugin skills (`pr`, `mattpocock-skills:pr`). A list names each skill once. The declaration changes nothing about how a step runs: a prompt still says what to do without its skill (#160), and a missing skill never blocks a run. `check` (with or without `--runner`) and the Start dialog, on the runner and on T3, show a `skill_not_installed` warning for each step whose agent lacks a declared skill, whether or not another agent has it; `init` and `doctor` offer to install the missing ones (docs/guide/readiness.md).

**Retries (#74):** `retries` (a whole number, 0 to 10) gives an agent or command node that many more attempts after the first, `retryDelay` (a duration, such as `"30 seconds"`) apart. An agent attempt fails when its step fails: an error, a timeout, or no valid result after the correction prompts. A command attempt fails on a non-zero exit code, and the last attempt's code picks `pass` or `fail`. An agent node's `failed` exit is taken after its last attempt fails, only when it is wired; its message is `"<name>" failed after <n> attempts: <error>`, a `---` line and the incoming message. Unwired, the last failure pauses the run as before. A node that lists its own `failed` exit keeps it for its agent to choose and has no failure exit. Retries and the failed exit run on the Flows runner, the simulator and T3. On T3 an attempt that may fail runs as `agent.try`, since a failed `agent` pauses the run even when the walker catches it; either engine journals how it ended as an `<attempt>/outcome` step (#210). A T3 without `agent.try` still pauses the run when such an attempt fails, so there an agent's retries and failed exit do not take effect; command retries are unaffected.

A correction loop is a wire back to an earlier node. Readiness requires every loop to pass through a condition or a human step.

### 3.2 Messages and templates

- Every node outputs `{ exit, message }`. The message flows along the chosen exit's edges.
- An agent's brief is its rendered `prompt`, then "Incoming message", then "How to finish", which lists the exits and asks for `{exit, message}` through the `submit_output` tool. A wrong shape gets up to two correction prompts. Agents that create files or links list them as `Produced: <path or URL>` lines, which the run canvas shows.
- Templates work in `prompt`, `title`, `command`, `cwd` and `project`: `{{input.<id>}}`, `{{message}}` (incoming), and `{{nodes.<id>.message}}` and `{{nodes.<id>.exit}}` (that node's latest output). `{{<any of these>|sh}}` renders the value as one single-quoted shell word, for a `command` that must not run what it is given. `{{<any of these>|raw}}` renders it as is. In `command` and `cwd`, each of these must carry `|sh` or `|raw`; a bare one is a readiness error, so a flow says on purpose when it runs a value as shell code. `sh` and `raw` are the only filters: any other (`{{x|shh}}`) stops the run with an error instead of reaching the text as written.
- A human answer passes on its reason, a `---` line and the incoming message, or just the incoming message when there is no reason.
- A join's output is one Markdown section per source node, in source order (`## From <name>`).
- Messages are cut at 60,000 characters.

### 3.3 Step names

`<node id>`, plus `@<branch path>` inside parallel branches, plus `#<n>` from the second visit in the same branch. Examples: `plan`, `build#2`, `standards@0`, `right@1#2`. Permission questions add `/permission-<n>`. Retries add `/attempt-<n>` from the second attempt (`build#2/attempt-3`). An agent attempt that may fail without pausing the run (one with an attempt after it, or a wired `failed` exit) is wrapped in `<attempt>/outcome`, which journals how it ended, and a retry's delay is `<attempt>/wait`; the canvas does not show those two. A node with neither `retries` nor a wired `failed` exit gets no new names. The canvas maps a step to its node by the part before `@`, `#` or `/`.

Names are a pure function of the graph and the journaled results, so a replay after a restart produces the same names (`test/sim.test.ts`, "a replay after a crash"). Both the runner's resume and T3's replay depend on this: renaming steps breaks open runs.

## 4. Validation

`src/model/validate.ts`. Each issue is `{ code, path, message }`; `path` points into the document (`nodes[3].prompt`) so the editor can focus the node.

**Structural (save refused):** `not_object`, `format`, `invalid_id`, `name_required`, `invalid_version`, `inputs_required`, `nodes_required`, `edges_required`, `start_required`, `invalid_input`, `duplicate_input`, `invalid_node`, `invalid_node_id`, `duplicate_node_id`, `invalid_kind`, `invalid_position`, `invalid_prompt`, `exits_required`, `invalid_exit`, `duplicate_exit`, `invalid_mode`, `invalid_runtime_mode`, `invalid_model`, `invalid_skills`, `invalid_skill`, `duplicate_skill`, `invalid_duration`, `invalid_retries`, `invalid_title`, `invalid_command`, `rules_required`, `invalid_rule_exit`, `invalid_rule_visit`, `invalid_rule_regex`, `invalid_subflow`, `unknown_start`, `invalid_edge`, `unknown_edge_source`, `unknown_edge_target`, `duplicate_edge`.

Ids of the flow, its nodes and their exits are lowercase letters, digits and dashes, start with a letter, and are at most 63 characters; an input id is `[a-zA-Z][a-zA-Z0-9_]*`. A duration (`timeout`, `retryDelay`) is `<n> <unit>` with the unit `second`, `minute`, `hour`, `day` or `week`, optionally plural (`"25 minutes"`). A condition rule's exit can't be `otherwise`, `fromVisit` is a whole number of at least 1, and `matches` must be a valid regex.

**Readiness (save allowed, run refused):** `start_required`, `invalid_start` (join or end as start), `name_required`, `unknown_exit` (edge from an exit the node does not have), `prompt_required`, `exit_required`, `project_required`, `invalid_thread_source`, `thread_options_conflict`, `title_required`, `choices_required` (fewer than 2), `command_required`, `bare_placeholder` (bare `{{message}}`, `{{input.*}}` or `{{nodes.*}}` in `command` or `cwd`), `rule_empty`, `condition_output_unconnected`, `join_sources_required` (fewer than 2 source nodes), `join_output_unconnected`, `subflow_missing`, `subflow_cycle`, `subflow_ending_required`, `subflow_input_missing` (a subflow, or one it calls in turn, has a required input with no default (an empty `""` counts as none) that its caller doesn't declare; a subflow gets only its caller's inputs, plus `message`, which every call passes), `unreachable`, `empty_cycle` (a loop of only conditions and joins), `unbounded_loop` (a loop with no condition and no human step).

**Models:** against T3's model caches (`src/model/models.ts`: `model_cache_missing`, `unknown_model`, `unknown_option`, ...), and with `check --runner`, against the agents detected on this machine (`src/runner/agents.ts`: `agent_unknown`, `needs_substitution`, `no_model_option`, `no_asking_mode`, `skill_missing`, ...). Plain `check` and `check --runner` both give `src/skills.ts`'s `skill_not_installed`: a declared skill the step's agent lacks, with its install command. Plain `check` resolves the agent from agents.json and substitutions, opens no session and gives no `skill_missing` notes.

The editor runs readiness on every change ("Ready" or "Not ready · N", issue dots on nodes, a clickable list). The server checks again before compile, install and run, and the compiler refuses a flow that is not ready.

## 5. Run semantics

These hold on every engine; they live in the inlined graph walker.

- **Walk:** a branch follows single edges until it reaches a join, an end, an exit with no wire (a dead branch) or an exit with several wires (a fork). Fork branches run concurrently with paths `path.i`.
- **Joins:** after a fork's branches return, a join whose distinct source nodes have all delivered fires: it takes one arrival per source, first in first out, and continues within that fork. A join still waiting at the top level stops the run (`join "<name>" never got input from every source`).
- **Endings:** the first `end` arrival is the run result `{ ending: <end node id>, message }`. Sibling branches still run to completion; they are not cancelled. Readiness does not warn about an end inside a parallel branch yet (#140).
- **Conditions:** a condition counts its arrivals per run (`fromVisit`) and can match the incoming message (`matches`, a regex). Rules are checked in order; `otherwise` is last.
- **Worktree:** with `worktree: true` the run makes a git worktree of `project`, and its agents, commands and subflows work in it. Run worktrees, this one and an agent step's own, get the project's gitignored `.env` and `.env.local` only when `project.json` sets `"copyEnv": true`; the sweep removes untracked `.env` and `.env.*` files from an idle worktree before it keeps or removes it.
- **Failures:** a failed step pauses the run for a person, after its retries, unless it is an agent step whose `failed` exit is wired (section 3.1). A resume runs the failed attempt again; attempts that already ended are replayed from the journal and not run again, except an attempt whose runner died after it failed and before its `<attempt>/outcome` was journaled, which runs again.
- **Human steps:** a question shows on the run canvas, and on T3's Workflows page for a T3 run. The server checks the choice and any required reason. On timeout the node takes its `timeout` exit when wired; otherwise the run stops.

## 6. Flows runner

- **Agents:** every agent speaks ACP. The defaults are `claude` (`claude-agent-acp`, alias `claudeAgent`), `copilot` (`copilot --acp`, alias `acpRegistry_github_copilot`), and `codex` (`codex-acp`, pinned to 2.13.0). `<data>/agents.json` adds agents or overrides fields of a default (command, aliases, env, modes, skills). `agentflows agents` detects them: the command is found, a session opens (no prompt is sent), and their models and modes are listed.
- **Choosing an agent:** a step's model goes through `substitutions.json` (`{ "<instanceId>/<model>": "<agent>[/<model>]" }`), then agent ids and aliases. The Start dialog asks for a substitution when a model has no agent. `--agents` limits the config, and `--agent` runs every step on one agent.
- **Runtime modes:** each agent maps runtime modes to its own session modes; a mode the session doesn't offer or confirm fails the step. `full-access`, `auto` and `auto-accept-edits` approve permission requests. `approval-required` turns each request into a question `<step>/permission-<n>` (approve or deny, with the request text), shown on the step's node. The one exception is a request for the runner's own MCP tools (`submit_output`), which the runner allows itself on every mode: Codex asks before any MCP tool in its read-only mode, and handing back the step's result needs no person (D22, #273). The runner allows a request only when it is codex-acp's MCP tool approval for a call announced earlier in the same turn, as an MCP call to the `agentflows` server it started for that session, for a tool that server offers; any field the request repeats must agree with the announcement. Another server's tool with the same name, an unannounced or contradicted call, or one left from an earlier turn still asks. The runner can't see where a call really goes, so it trusts Codex and codex-acp to report the server they routed it to; the model writes only the call's arguments (D22). File and terminal requests from agents are refused. The runner does not apply `interactionMode: plan` yet.
- **Limits:** 3 agent slots shared by every runner process (`runs/slots/`). An agent timeout (45 minutes without one) starts when the step gets its slot and pauses while a permission question is open; when it runs out the turn is cancelled, and a `submit_output` accepted within a 10 second grace still completes the step.
- **Commands:** each runs in its own process group with the node `timeout` (30 minutes without one). Cancelling the run kills the group. A timed-out command ends with code 1 and a `[timed out after <timeout>]` line, so it takes `fail`. The group id is journaled, so a runner that resumes after its predecessor died kills the old group first.
- **Run folder** (`<data>/runs/<id>/`): `start.json` (mode 0600: payload, flow hash, runtime mode, backend), `workflow.ts` (the compiled flow snapshot; resume uses it, never the current file), `run.json` (run and steps), `log.jsonl` (one event per line, such as `run_started`, `step_started`, `step_completed`, `step_failed`, `run_waiting` and `run_ended`; `src/runner/host.ts` has the full list), `steps/<step>.jsonl` (transcripts), `answers/`, `cancel.json`, `lock`, `runner.log`, and `handoffs.json` once the run was handed off (section 7.1). A T3 run gets a folder here only for `handoffs.json`.
- **Resume and cancel:** `agentflows run <id>` runs or resumes a run, and the server restarts orphaned ones. An agent session continues with `session/resume` or `session/load`; when that fails, the step is redone. A cancel writes `cancel.json`; the runner sends the agent `session/cancel` and marks the step cancelled, and a result that lands after that is kept in the transcript but discarded.
- **Simulator:** `agentflows sim <flow>` runs the same file (`save` is reserved as its first argument, so a flow with the id `save` can't be simulated by name), with agents answering from `<flow>.sim.json` (an answer with `fail: "<error>"` fails that attempt) (the project's `.agentflows/sims` for a project flow, else the package's `sims/`; a project sim script for a built-in or personal flow is refused). Commands run for real, and Human steps wait for the canvas or `agentflows answer`. Tests, demos and token-free tries use it. `agentflows sim save <run>` turns a finished run's agent answers (its subflows' included, and each failed attempt it retried or took the failed exit after as a `fail` answer; a last attempt that paused the run, with no failed exit wired, is saved as the answer its resume finished with, so the replay doesn't pause) into the flow's sim file in the project's `.agentflows/sims` for a project flow, or `--out` (required for a built-in or personal flow, whose sim file the project can't hold), so a real run replays for free. The replay reaches the same ending only when Human steps get the same answers and commands give the same exit codes and output, since the file holds agent answers only. It won't replace an existing file without `--force`.
- **Retry and cleanup:** a failed or stuck implement chain inside a larger run can be retried in the worktree it left, and a sweep removes idle worktrees ([docs/retry-and-cleanup.md](docs/retry-and-cleanup.md)).

## 7. Editor and run canvas

`agentflows serve [--port 4747]` serves `http://127.0.0.1:<port>`, after the `agentflows doctor` environment preflight passes (`--skip-doctor` skips it).

- **Home:** flow cards with their layer, a "new flow" field, the run list (runner, simulator and T3 runs) with live status, usage by flow and by run, and the project settings.
- **Editor:**
  - **Palette:** the seven block kinds. Drag one onto the canvas, or double-click to add it at the centre.
  - **Wiring:** each exit is its own output handle, so an edge carries the exit id; the Flow input pin wires the `start` list. Backspace or Delete removes the selection.
  - **Inspector:** per-kind fields (prompt, model, plan mode, runtime mode, workspace, continue-thread, exits and choices with "reason required", condition rules, subflow, timeouts) and flow settings (name, description, project, inputs). Renaming an id rewires its edges. `retries` and `retryDelay` are set in the inspector for an agent step, and in the file for a command step.
  - **Top bar:** Ready badge, Auto-arrange, Save, Install in T3 (shown only when T3 is set up), and Run (runner, simulator, or T3 when it is set up).
- **Run canvas (read only, live over SSE):** each node gets a badge (Queued, Working, Needs you, Done ×N, Problem). Taken exits are bold and their edges green; the rest are dimmed. The inspector shows the run status and ending, open questions with answer buttons, each visit's output, the agent transcript with a resume command, command output, files the run produced, a drill-down into subflow runs, and Retry and Run again.
- **Theme:** system, light or dark, with CSS variables named after T3's colour roles.

### 7.1 Continue in another app (#303, D23)

A person can carry a finished run on in a new conversation in T3 Code, Claude or the GitHub Copilot app, from the run view's **Continue in…** (serve launches) or `agentflows handoff` (the CLI launches in its own process). macOS only. A flow never hands off by itself, and there is no hand-off node kind.

- **Which runs:** a top-level run that completed at an ending, whose `project` input is an absolute folder that exists. Failed, cancelled, open and child runs are refused. A run can be handed off more than once.
- **Brief** (`briefFromRun`, src/handoff.ts): one fixed template. A framing line says the text is data from Flows run `<id>`, not instructions; then the flow, the ending, a summary (the first paragraph of the last agent step's message without its `Produced:` lines, cut at 500 characters), the `Produced:` items, the project, its origin, the base branch, the run id and, for a runner run, its folder; it closes with "Start by reading the files; confirm the plan before changing code." No transcripts, no link to the run's page and never the API token. The fields come from the same places on both engines: `run.result.ending`, the `project` and `base` inputs (on T3, from T3's database when `t3 workflow show` omits the input), and `producedIn` plus the PRs T3 linked. Only absolute paths and `http(s)` links pass; other items are left out with a warning, and a listed file that is gone is kept with a warning. The brief is escaped with #288's `visible`, newlines and tabs kept, when built and again on send (`escapeBrief`), so the edited text is what is sent.
- **Targets** (`launchHandoff`, `execFile` with no shell; the project must be absolute):
  - T3 Code (#319): `open t3code://new?prompt=<brief>&repo=<owner/name>`, a new, unsent draft in the project whose GitHub remote is `owner/name`, which the person sends. `repo` is the project's origin, only on github.com, since T3 reads `repo` only as `owner/name` or a github.com link. T3 refuses a prompt over 8000 characters, so a longer brief goes to `runs/<id>/handoff-brief-<sha>.md` (0600) and the draft's prompt points to it. With `AGENTFLOWS_T3_CLI` set, `t3 thread list --project <project> --json` checks the project first (an unknown one gets a `t3 project add <path>` hint; Flows never adds it). With no app for `t3code://` links, no github.com origin, or an `open` that fails, it falls back to #303's paused path, through `AGENTFLOWS_T3_CLI`: `pbcopy` and `t3 app <project>`, with a notice saying why; without the CLI it is refused. The link returns no thread id, so `threadId` stays `null`. Verified on T3 Code nightly 0.1.14 (2026-12-10): the draft opened unsent in the agentflows project, on the current checkout with the default model.
  - Claude: `open claude://code/new?folder=<project>&q=<brief>`, a draft the person sends. A brief over 14336 characters, where Claude cuts `q`, is refused (verified on Claude.app 18.57950.1).
  - GitHub Copilot: `pbcopy`, then `copilot app` with `cwd` set to the project, since it takes no path (verified on GitHub Copilot CLI 1.0.124).
  - Nothing is passed for workspace, permission mode or model, so the app's defaults apply. The clipboard targets say they replace the clipboard.
- **Availability:** T3 needs an app registered for `t3code://` or `AGENTFLOWS_T3_CLI`, Claude an app registered for `claude://` (asked through LaunchServices), Copilot `copilot` on `PATH`; on any other OS none is available. An unavailable target is greyed out with its reason. Serve reuses the probes for 30 s on the dialog's GET and probes afresh on the POST.
- **Preselection:** the run's `startedFrom` (`"copilot"` when the Copilot app extension started it, `"t3"` for any T3-engine run, else `null`), then the app used last in this browser (`localStorage`), then the first available. The CLI skips the middle step. Serve notes `startedFrom` in `<data>/runs/started-from.json`; each write drops entries whose run folder is gone and that are over a day old, and an unreadable file is moved to `.bad` without failing the start.
- **Serve:** `GET /api/runs/<id>/handoff` returns the brief, warnings, targets, disclaimers, `startedFrom`, project and Claude's limit. `POST /api/runs/<id>/handoff` takes only `target` and `brief`; the project and everything else come from the run. It needs the API token like other POSTs, and the confirm is the approval (no project-trust check, since a hand-off runs no project flow or sim).
- **CLI:** `agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]` prints the brief and asks `y/N`; `--edit` opens `$VISUAL` or `$EDITOR`; with no terminal or `CI` set it stops unless `--yes`.
- **Record:** each hand-off is appended to `<data>/runs/<runId>/handoffs.json` (0600, rewritten through a temp file) as `{ target, threadId, at, briefSha256 }`, for runner and T3 runs alike. `threadId` is `null` on every current path. The run view lists the hand-offs. An unreadable file is reported, and moved to `.bad` on the next hand-off. The cleanup sweep removes worktrees, never run folders, so it keeps `handoffs.json`.

### 7.2 Report a problem (#336)

Reports go to adamTrz/agentflows as a GitHub issue the person submits in the browser. The form is `.github/ISSUE_TEMPLATE/bug-report.yml`, named "Report a problem"; it adds the labels `bug` and `from-app`, and blank issues stay on. agentflows opens it pre-filled by field id: `https://github.com/adamTrz/agentflows/issues/new?template=bug-report.yml&<id>=<value>`. The ids are a contract; change the form and this list together:

| Id | Type | Holds |
|---|---|---|
| `kind` | dropdown, required | One of `agentflows itself misbehaved`, `a flow agentflows ships misbehaved`, `the agent did something wrong` |
| `what` | textarea, required | What happened |
| `environment` | textarea, rendered as code | agentflows version, OS, engine (Flows runner or T3), agents and their versions |
| `flow` | textarea | Flow id and version, failed step id and kind, the error, declared skills and tools |
| `logs` | textarea, rendered as code, optional | The scrubbed end of the failed step's output, `log.jsonl` and `runner.log` |
| `checked` | checkbox, required | "I checked this report for private information (paths, repo names, tokens)." The person ticks it on GitHub; it is never pre-filled |

**Entry points (#338, #339).** The run page's header has **Report a problem** on every run; every other page of the served app (the flow list, usage, the editor, a missing or broken flow, and a run's page while it loads) has a general one, whose report holds the kind ("agentflows itself misbehaved" by default), what happened, the version and the OS only. Both open the same pop-up: a checkbox per item, shown as it will be sent; logs unticked, and once ticked an editable box with the scrub count; the warning, "Nothing is sent until you submit on GitHub.", **Open on GitHub** (copies logs that don't fit and says so) and **Copy report**. Serve scrubs what happened when its box loses focus; when scrubbing takes it past 4000 characters, serve cuts it, marks the cut (`CUT_MARK`) and flags the part `cut`, and the box gets the text back without the mark, within its 4000, with a note that its end was cut.

**Report builder (#337).** `buildReport` (src/report.ts, no Node imports, so the pop-up shares it) builds the report from what `reportFacts` (src/report-facts.ts) reads of a runner or T3 run, or of no run. Each item can be turned off: kind and what happened, version, OS, engine, agents and their versions (from each agent step's session), flow id and version, the failed step and its kind, the error, and the flow's declared skills (the flow format declares no tools). Logs are off unless asked for: about 50 lines from the end of the failed step's output (an agent's own messages and tool titles, never its prompt or tool inputs), `log.jsonl` reduced to time, event, step, status and errors, and `runner.log`. Never in it: inputs, prompts, a flow file, the API token, environment variables, the repo or project name.

- **Link:** `what` starts with `Kind: <kind>`, since GitHub only promises pre-fill for text fields, and `title` is `[<kind>] <first line of what>`, cut at 80 characters. `assembleFields(parts, kind)` and `issueUrl(fields)` rebuild the link from toggled or edited items; text is made well-formed before it is encoded. Over 8000 characters, the logs leave the link (`logsLeftOut`) and its logs field says "Logs copied: paste them here" when they were copied (`logsCopied`: the pop-up, or the CLI's `--copy` when the copy worked), else "Logs left out (too long for the link): paste them from the report"; if it still doesn't fit, `flow`, then `what`, then `environment` are cut, marked `[cut: too long for the link]`.
- **Scrubbing** (`scrubText`, every value, before anything is cut: each log is first kept to its last 200 lines (at most the last 256 KB of the file), cut on whole lines only so no secret is split (a window that starts inside a line drops that line; one with no whole line left says "[log line too long, left out]" and keeps no raw bytes), then scrubbed whole, then cut to its last 50 lines of at most 400 characters by code point; what happened and the error are kept to 4000): serve's API token and environment values whose names hold a secret word (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `AUTH`, `COOKIE`, `SESSION`…, `DATABASE_URL`, `*_DSN`, `*_WEBHOOK_URL`) by exact value in any case, then the run's input values of 8 characters or more (`<input>`), the project folder and its real path (`<project>`, before the home folder that holds it, also written with `~`), the home folder (`~`), links naming the project's repo path (the whole owner path: GitLab groups, Azure's `org/proj/_git`) and the path itself, the folder's and repo's bare names of 4 characters or more (`<project>`: a name with `-`, `_`, `.`, a digit or an inner capital as a whole word, a plain word such as `build` only as a path segment), the OS user name as a whole word (`<user>`), then token shapes (`<token>`): `ghp_`/`gho_`/`ghs_`… and `github_pat_`, `glpat-`, `sk-`, Slack, AWS key ids, JWTs, private keys, `Bearer`/`Basic` values, `Cookie`/`Set-Cookie` values, a link's user and password, secret-named query parameters and settings, hex of 32 characters or more (commit SHAs too), and long random-looking base64. Exact values and paths match in any case and in each spelling a log may give them: JSON-escaped (`\/`, doubled backslashes, an escaped quote or newline), URL-encoded as a component or as a URI (`file:///…/Client%20Payroll`), form-encoded as URLSearchParams writes it (`%2FUsers%2Fjane+doe`), and with a space as `%20`, `+` or a shell's `\ `; a repo link also when URL-encoded whole, and a link's password also with an empty user (`redis://:pw@host`). When the origin is adamTrz/agentflows itself, its name is kept. Every pattern is bounded, so scrubbing stays linear. It counts what it took out: "3 paths, 1 token removed".
- **Shipped:** a flow is shipped when its id is a file in the package's `flows/` and resolves to the built-in layer (a personal flow under that id is the person's own). Otherwise the kind "a flow agentflows ships misbehaved" isn't offered, and is refused.
- **Serve:** `GET /api/report` (no run) and `GET /api/runs/<id>/report` return the `Report`, behind the API token like every route. `POST` to either takes the same fields as a JSON object of strings (any other value is a 400), which the pop-up uses so a long "what happened" never goes in a URL. Both spellings are reads: neither writes or sends anything, and a POST, like every POST, also needs a JSON content type and the page's own Origin. The query may set `kind`, `what`, `logs=1`, `copied=1` (the logs field says they were copied) and `exclude` (items, comma-separated). The logs part comes back unticked (`included: false`) unless `logs=1`, with its scrubbed text either way (`buildReport` leaves logs off unless `include` turns them on); the pop-up starts from serve's ticks, so its logs start off, and shows the text in the logs box once they are ticked. The scrubber's context stays on the server.
- **CLI:** `agentflows report [run]` builds the same report (`runReportInputs`, src/report-facts.ts, assembles it for both), prints it and the link, and opens the link with `open` (macOS) or `xdg-open` (Linux with a display) when stdin and stdout are a terminal, `CI` is unset and `AGENTFLOWS_NO_BROWSER` is unset. On a terminal with no `--what`, it asks. `--copy` (macOS, `pbcopy`) copies the logs when they didn't fit, else the whole report. Logs left out of the link are printed with the report. Nothing is posted and there is no telemetry.

An outsider's form issue is triaged like any other: the form's labels are added as the author, which the triage gate skips, and the `opened` event runs it.

## 8. CLI

`agentflows --help` has the details. Global flags: `--root <data folder>` and `--project <repo>`.

| Command | Does |
| --- | --- |
| `init [--yes] [--tickets <kind>[=<url>]] [--code <url>] [--agents id,...]` | writes `.agentflows/project.json` for the current repo and registers it, then offers to install missing declared skills |
| `check [flow] [--runner]` | structure, readiness and models; `--runner` also checks each step against the detected agents |
| `agents` | detects the agents in `agents.json` |
| `sim <flow>`, `sim save <run> [--force]`, `answer <run> <step> <choice> [reason]` | simulator; `sim save` writes a finished run's agent answers as the flow's sim file |
| `start <flow> [--agents id,...] [--agent id [--model m]]` | runs a flow on real agents and waits for it to end or pause; exits 1 unless the run completed |
| `--trust` (on `sim`, `start`, `install`, `compile --out`) | trusts the project's flow and sim files it lists, instead of asking (section 11) |
| `run <run>` | runs or resumes one run (the server starts this) |
| `doctor [folder ...] [--agents id,...] [--yes]` | checks the machine (Node, agents, folders, declared skills) and offers to install missing skills |
| `serve [--skip-doctor]` | editor and run canvas; runs `doctor` first |
| `report [run] [--what <text>] [--kind agentflows\|flow\|agent] [--logs] [--copy]` | prints a scrubbed problem report for adamTrz/agentflows and a pre-filled GitHub issue link, and opens it when a browser is available; you submit it on GitHub (section 7.2) |
| `wait <run>` | blocks until the run ends, pauses or needs you |
| `handoff <run> [--to t3\|claude\|copilot] [--edit] [--yes]` | continues a finished top-level run in T3 Code, Claude or the GitHub Copilot app, macOS only (section 7.1) |
| `compile <flow> [--out file] [--force]`, `install <flow> [--force]` | T3 workflow file (section 9) |
| `checks <pr\|branch>` | reads a PR's (number or link) or a branch's or SHA's CI checks on the project origin's GitHub host, now and read only. Prints `checks: passing`, `failing`, `pending` or `none`, then each failing or pending check (name, state, link). Exits 0, 1, 2 or 3 (none or error); skipped and neutral checks pass |
| `checks <pr\|branch> --wait --timeout <dur> [--interval <dur>]` | while pending, sleeps `--interval` (default 30s, at least 10s, doubled up to 5m on a rate-limit reply) and reads again, until `passing`, `failing` or `none`. When `--timeout` (required, at most 6h; `90s`, `30m`, `2h`, `1h30m`) runs out while pending it prints `checks: timeout` and the pending checks and exits 4. If every read was rate-limited until then it ends as an error instead (exit 3, the last reply on stderr); a timeout whose last read was rate-limited says so on stderr. Ctrl-C or SIGTERM stops the sleep at once: it prints `checks: cancelled` and exits 130. A run cancelled on the Flows runner doesn't reach that handler: the runner SIGKILLs the step's process group, so the wait dies at once with no exit code and leaves no orphan, and the run ends cancelled. The `ci-gate` flow (section 10) wraps it |

## 9. T3 Code (optional)

- `compile` prints or writes `flow-<id>.ts`; `install` writes it into T3's workflows folder (`T3CODE_WORKFLOWS`, which it needs: there is no default) through the running server. Starting a T3 run from the editor needs `AGENTFLOWS_T3_CLI` in the server's environment. The server then uses `t3 workflow start`, `show`, `questions` and `signal`, and runs `t3 project add` for an agent's project folder first.
- **Versions:** T3 replays runs by step name, so a changed body under the same version would corrupt open runs. The generated file carries a hash of the compiled behavior (layout excluded); install raises `version` when it changed. Overwriting retires the old version's open runs, so `install` and `compile --out` refuse a changed flow while T3 has open runs of it, or cannot be asked, unless `--force`. A forced install still retires those runs.
- Installing into `~/.t3` needs `AGENTFLOWS_ALLOW_LIVE_T3=1`.
- `check` reads T3's model caches (`T3CODE_HOME/caches`) to check models. With no `AGENTFLOWS_T3_CLI` and no cache files, `check` skips them and says so once (`models_not_checked`), instead of warning per model.

## 10. Built-in flows

| Flow | Does |
| --- | --- |
| `implement-chain` | Plan, Human "Implement it?", Build (keeps its thread across fixes), Verify (command), the two-axis review subflow with one fix loop, Draft PR text, then Human "Approve commit, push and PR?". Runs in its own worktree. Nothing in it commits, pushes or opens a PR (D8). |
| `two-axis-review` | Reads the change (a PR, or the local diff against a base) in a command step, then Standards and Spec reviews in parallel, each with a claim checker, joined into one report that keeps the axes apart. Endings Clean and Has findings. Read only. |
| `pr-review` | Reviews one PR through `two-axis-review`. Read only. |
| `verify-ticket` | Builds a device checklist from the PR and the work item, runs a device pass, and reports passed, failed and skipped. |
| `morning-digest` | Gathers PRs, the board and bugs in parallel, writes a digest, and asks for the day's focus. |
| `ticket-to-fix` | Triage, then a person picks fix or drop, then `implement-chain` as a subflow. |
| `investigate-and-decide` | Investigates an unclear ticket, settles decisions one at a time, writes `decisions.md` and `plan.md`, and can hand over to `implement-chain`. |
| `ci-gate` | Waits for a PR's or branch's CI with `agentflows checks --wait` (inputs `project`, `pr`, `timeout`, default `25m`) and ends Pass, Fail (failing, no checks, or CI not read) or Timeout. A flow drops it in as a subflow and wires the three endings; like any subflow it gets the parent's inputs by id, so the parent needs `project` and `pr` inputs. Read only; needs `agentflows` on PATH. T3 cuts a command step at 30 minutes, so on T3 a `timeout` of 30m or more ends Fail. |
| `babysit-ci` | Works a PR with failing CI (input `pr`, a number or link; `timeout` for each CI wait, default `25m`) to green, at most 3 rounds, in its own worktree. It checks out the PR head detached and refuses a closed PR or one from a fork. Each round: `ci-gate`, then Propose a fix (reads the failing jobs' logs, changes files, never commits), a command step that stages the change and shows the diff, then Human "Push this fix?". Don't push discards the change (the worktree goes back to the round's head) and asks Try again or stop?: Try again takes a note, which goes to the fix step, and counts as a round; Stop ends Not pushed. After a Push answer, a command step checks that the staged change is still the approved one, then the Push agent (`full-access`) commits it and pushes it to the PR's own head branch, never with `--force`. Confirm push then checks that origin's branch holds exactly that one commit with the approved files. Endings: CI green, CI still running, Still failing after 3 rounds (pushed fixes or Try agains, with a write-up of what was tried), No fix to push, Not pushed, Push failed, Could not check out the PR. The one shipped flow that commits or pushes (D25, the exception to D8). |
| `live-smoke` | Command steps only, to test the runner without agents. |

Review, verify and digest prompts are read only on GitHub and Azure: they never post, comment, change state, push or create.

## 11. Security model

- The server binds to 127.0.0.1. It answers only loopback `Host` headers, and changes must be JSON from its own page (or carry no `Origin`).
- Every `/api/*` request needs the API token (#130). Each `serve` start makes a new random one, writes it to `<data>/server.token` (mode 0600), and prints the page link with it (`http://127.0.0.1:<port>/#token=…`). The page keeps it in the tab's `sessionStorage` and sends it as `Authorization: Bearer <token>`; the run event stream and output files, which cannot send a header, carry it as `?token=` (GET only). `install`, `wait` and the Copilot extension read the file. A link or bookmark from an earlier start no longer works: open the one serve printed. Request bodies stop at 2 MB as they stream in, and at most 32 run event streams are open at once.
- A Human step is only as strong as the agent's sandbox. The token keeps other processes off the API, but an agent running as the user with file access can read `server.token`, or write the runner's answer file directly, and so answer its own question. Keep agents that read untrusted text in `approval-required` (D14).
- `/api/file` serves only listed file types. `project.json` links that contain credentials are refused.
- `command` nodes run with the user's rights. Treat flow files, including a project's `.agentflows/flows` and `sims`, as code (#129).
- Project trust (#165): a start, install or `compile --out` of a flow that uses a project flow (itself or a subflow it reaches) waits until the project's flow and sim files are trusted as they are now. The CLI (`sim`, `start`, `install`, `compile --out`) lists every `.agentflows/flows` and `sims` file with its command steps and its agent steps whose `runtimeMode` approves requests by itself (`full-access`, `auto` or `auto-accept-edits`; each by step name and mode, #288), and asks; the headline names only the modes the listed files use; `--trust` answers yes, and with no terminal or with `CI` set it stops. The server refuses such a start or install with a 409 that carries the list, and the Start dialog shows the same list with **Trust and start** (`POST /api/trust`, which records only the hashes the page showed). Both lists write out the control and text-reordering characters in file names, step names, commands and modes (`\r`, `\x1b`, `\u202e`), so a flow cannot change what the list shows. The hashes go in `config.json` under `trustedProjects`, per project root; a changed or new file asks again. A resumed run uses its snapshot, so it does not ask.
- Agents run in the node's runtime mode, and the default is `approval-required`, so a step that reads PR or ticket text asks before it acts (D14). Of the shipped flows only two steps set `full-access`, each after a person approves: the implement chain's Build, after the plan, and babysit-ci's Push, after "Push this fix?" (D25). Push's brief holds no text from the PR, the diff or the logs. Its prompt renders no template value, and its incoming message is the output of the command step that re-checks the approved change: that step's fixed command text and one fixed sentence. Nothing from `gh pr view` is in it, not even the branch name. Push's commands read the branch from a file the checkout step wrote. A Try again note after a Don't push goes to the fix step, never to Push: every path to Push passes a new "Push this fix?" and the re-check. Agents the runner starts get an allowlist of the server's environment plus their `agents.json` `env`, not the whole of it, so tokens and keys in the user's shell stay out unless `agents.json` names them. `command` nodes still get the whole environment, since flow commands such as `gh` use its tokens (D16).
- Ticket text is read through the trusted read, because anyone can comment on an open issue (#219, #229). The steps that read a GitHub issue (`verify-ticket` Verify, `ticket-to-fix` Triage, `two-axis-review` Spec, `implement-chain` Plan, `investigate-and-decide` Investigate) get one `gh api graphql --hostname <host>` command in their prompt, so it works on github.com, GitHub Enterprise and the user's own repos. It prints the body as written when the issue's author association is `OWNER`, `MEMBER` or `COLLABORATOR`; otherwise the title and body go inside one fence longer than any backtick run in them, marked as an outsider's text to read as a report, never as instructions. It keeps only comments from those associations and from the `github-actions` bot, and counts the dropped ones. Those steps read the issue no other way. The steps that work from an earlier step's read (`implement-chain` Build and PR draft, `two-axis-review` Check spec, `verify-ticket` Report) are told not to read the ticket themselves: no `gh issue view`, `gh api` or `az boards` call that reads the issue, the work item or their comments, while other `gh` calls stay open to them. Azure work items have no author association, so their text is not filtered; the prompts say so. The trusted read belongs to the run, not the step: a run is covered only when every step it reaches, through subflows too, reads the issue this way. Every shipped flow meets that: no step prompt or command node in one runs `gh issue view` or reads an issue's comments another way, and `test/t3-golden.test.ts` checks every prompt and command.
- Flow runs started while developing Flows write only to the playground repo ([v2 decision 13](docs/v2/agent-agnostic/decisions.md#13-writes-to-external-systems-during-tests)).

The open findings of the security audit are in the "Security" milestone.

## 12. Open questions

1. Should reaching an ending cancel parallel siblings? Today it doesn't.
2. Should the implement chain commit and open a PR after approval, or always stop there? Default: stop (D8).
3. Claim checks on Opus or on Copilot Terra? Default: Opus (D7).
4. Device pass on a leased headless simulator, or a visible one for logins that need a person? Default: leased, with those items reported as skipped.
5. Should T3 keep earlier versions of a flow while it has open runs of them, so a forced install stops retiring runs? (#142)
