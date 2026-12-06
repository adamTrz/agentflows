# Flows: specification

Status: prototype built; all three live runs on an isolated T3 build completed (the progress log is kept outside this repo). This spec describes the working version a later session should build, starting from this prototype. Decisions and their reasons are in DECISIONS.md; research is in `research/notes-*.md` (not tracked) and `docs/research/`.

## 1. Goal

Bring AgentEasel's Flows into T3 Code without a second app: a visual graph of Agent steps, Human steps (approval and decision), parallel branches with joins, conditions, correction loops, subflows and named endings, with a drag-and-drop editor and a live, read-only run canvas.

## 2. Architecture

```
flows/*.flow.json  --(compile)-->  <T3 home>/workflows/flow-<id>.ts  --(T3 Workflows engine)-->  agent threads, asks, journal
      ^                                                                         |
      | edit (React Flow editor)                                               | t3 workflow show/questions --json (poll)
      |                                                                         v
  agentflows server (127.0.0.1:4747)  <-----------------------------  run canvas (same page, read only)
      |                                                                         |
      +----------------------  t3 workflow signal  <-------  Human step answered on the canvas
```

- **Source of truth:** one JSON file per flow in `flows/`.
- **Execution:** T3 Code's native Workflows engine (Labs). The compiler emits one self-contained workflow file per root flow, with its subflows bundled. The engine provides durability, journaling, replay after restart, pause and resume, agent threads, structured results, human questions, a CLI and its own Workflows page.
- **Runner:** a small graph walker (`src/runtime/interpreter.ts`, about 250 lines), inlined into each generated file. It turns graph semantics (exits, fan-out, joins, loops, conditions, subflows, endings) into T3 primitives with deterministic step names.
- **UI:** a local server (`src/server/server.ts`) serves the editor and run canvas (`web/`, React 19 and @xyflow/react 12, elkjs for auto-arrange). It is opened in T3's Browser panel with `preview_open { target: { kind: "environment-port", port: 4747 } }` or a `t3.json` script with `previewUrl` and `autoOpenPreview`.
- **Simulator:** the Flows runner (`src/runner/`, one detached process per run) runs the same generated file against its own `T3` host (real `effect` 4.1.5, the version T3 pins). Agents answer from `sims/<flow>.sim.json`; commands run for real; Human steps wait for an answer file or the canvas. It is used by tests, demos and flows that must not spend tokens.

Why this shape and not a T3 fork or an Easel-style engine: DECISIONS.md D2 and D3.

## 3. Flow model (format `agentflows/v1`)

Types: `src/model/flow.ts`. Example: `flows/implement-chain.flow.json`.

```ts
type Flow = {
  format: "agentflows/v1";
  id: string;              // [a-z][a-z0-9-]*, also the T3 workflow name suffix: flow-<id>
  name: string;
  version: number;         // T3 workflow version; raised automatically on install when behavior changes
  description?: string;
  inputs: { id: string; description?: string; required?: boolean; default?: string }[];
  project?: string;        // agent project folder or T3 project id; templates allowed ("{{input.project}}")
  model?: { instanceId: string; model: string; options?: { id: string; value: string | boolean }[] };
  start: string[];         // node ids that receive the flow input (several = parallel start)
  startPosition?: {x,y};   // editor only
  nodes: FlowNode[];
  edges: { from: string; exit: string; to: string }[];
};
```

### 3.1 Node kinds

| Kind | Fields | Exits | Runs as |
| --- | --- | --- | --- |
| `agent` | `prompt`, `exits[]`, `model?`, `interactionMode?` (`default` or `plan`), `runtimeMode?`, `workspace?`, `continueThreadOf?`, `timeout?` | its `exits` | `agent(step, { brief, project or thread, returns: {exit, message}, ... })` |
| `human` | `title`, `choices[]` (each `{id, name, description?, requireReason?}`), `timeout?` | its `choices`, plus `timeout` when wired | `ask(step, { title, choices, data: {flow, node, message}, timeout })` |
| `command` | `command`, `cwd?`, `timeout?` (Flows runner only) | `pass`, `fail` | `step(step, ..., runShell(command))`, exit code 0 is `pass` |
| `condition` | `rules[]` (each `{exit, name, fromVisit?, matches?}`) | rule exits, then `otherwise` | `step(step, ..., succeed(chosenExit))` |
| `join` | none | `output` | `step(step, ..., succeed(combinedMessage))` once all sources delivered |
| `subflow` | `flow` (another flow id) | the child flow's `end` node ids | `invoke(step, childDefinition, { ...inputs, message })` |
| `end` | `description?` | none | `step(step, ..., succeed(message))`; the run returns `{ ending, message }` |

Command steps: in T3 output `runShell` is `exec` with a fixed 30 minutes. For the Flows runner the compiler swaps in a `runShell` that starts the command in its own process group, kills the group when the step is interrupted (a run cancel, for one), and applies the node `timeout` (30 minutes without one). The group id is journaled, so a runner that resumes a run, or records a cancel, after its predecessor died kills the old group before any step is redone. A timed-out command ends with code 1 and a `[timed out after <timeout>]` line, so it takes `fail`.

Agent steps on the Flows runner: a run cancel sends the session `session/cancel` and marks the step cancelled; a result that lands after it is discarded and kept in the transcript, with its tokens. The node `timeout` (45 minutes without one) starts when the step gets its agent slot, covers correction prompts and pauses while a permission question from the step is open; when it runs out, the turn is cancelled and an accepted `submit_output` within a 10 second grace period still completes the step. A node with no `runtimeMode` takes `runtimeMode` from `config.json` in the user data folder when the run starts, `full-access` when unset. A value that is not one of the four modes is an error (in `check` and when the step starts), never an approval. `full-access`, `auto` and `auto-accept-edits` approve permission requests; `approval-required` turns each into a question `<step>/permission-<n>` (approve or deny, with the request text), answered like a Human step and shown on the step's node. ACP can only answer a request with one of the options the agent offers, so a deny with no reject option (or an approval with no allow option) cancels the turn, and the step fails naming the request. Other agent requests (files, terminals) are refused.

Mapping to the brief: Agent steps (agent); Human approval and decision (human, any number of choices; Easel only had two fixed exits); parallel branches (one exit wired to several nodes, or several `start` nodes); joins (join); conditions (condition, by visit count or message regex); correction loops (a wire back to an earlier node, bounded by a condition or passing through a human node); subflows (subflow); named endings (end nodes).

### 3.2 Messages and templates

- Every node outputs `{ exit, message }`. The message flows along the chosen exit's edges.
- Agent briefs are `prompt` (rendered) + "Incoming message" + "How to finish" (lists exits; asks for `{exit, message}`). T3 enforces the shape through `returns` (up to two correction prompts by the engine). The Flows runner does the same once for every agent backend (`src/runner/agent.ts`, same wording, tool `submit_output`).
- Templates in `prompt`, `title`, `command`, `cwd`, `project`: `{{input.<id>}}`, `{{message}}` (incoming), `{{nodes.<id>.message}}` / `{{nodes.<id>.exit}}` (latest output of that node). `{{<any of these>|sh}}` renders the value as one single-quoted shell word, for a `command` that must not run what it is given.
- A human answer passes on `reason + "---" + incoming message` (or just the incoming message without a reason).
- A join's output is one Markdown section per source node, in source order (`## From <name>`).
- Messages are cut at 60,000 characters.

### 3.3 Step names (the contract with T3 and the canvas)

`<node id>` + `@<branch path>` inside parallel branches + `#<n>` from the second visit in the same branch. Examples: `plan`, `build#2`, `standards@0`, `right@1#2`. The canvas maps a step to its node with the part before `@` or `#`. Names are a pure function of the graph and journaled results, so a replay after a restart produces the same names (tested: `test/sim.test.ts`, "a replay after a crash").

## 4. Validation and readiness

Two tiers, as in Easel (`src/model/validate.ts`). Each issue is `{ code, path, message }`; `path` points into the document (`nodes[3].prompt`) so the editor can focus the node.

**Structural (save refused):** `format`, `invalid_id`, `name_required`, `invalid_version`, `inputs_required`, `nodes_required`, `edges_required`, `start_required`, `invalid_input`, `duplicate_input`, `invalid_node`, `invalid_node_id`, `duplicate_node_id`, `invalid_kind`, `invalid_position`, `invalid_prompt`, `exits_required`, `invalid_exit`, `duplicate_exit`, `invalid_mode`, `invalid_model`, `invalid_duration`, `invalid_title`, `invalid_command`, `rules_required`, `invalid_rule_exit`, `invalid_rule_visit`, `invalid_rule_regex`, `invalid_subflow`, `unknown_start`, `invalid_edge`, `unknown_edge_source`, `unknown_edge_target`, `duplicate_edge`.

**Readiness (save allowed, run refused):** `start_required`, `invalid_start` (join or end as start), `name_required`, `unknown_exit` (edge from an exit the node does not have), `prompt_required`, `exit_required`, `project_required`, `invalid_thread_source`, `thread_options_conflict`, `title_required`, `choices_required` (fewer than 2), `command_required`, `rule_empty`, `condition_output_unconnected`, `join_sources_required` (fewer than 2 source nodes), `join_output_unconnected`, `subflow_missing`, `subflow_cycle`, `subflow_ending_required`, `unreachable`, `empty_cycle` (loop of only conditions and joins), `unbounded_loop` (loop with no condition and no human step).

The editor runs readiness on every change (badge "Ready" / "Not ready · N", issue dots on nodes, clickable list). The server re-checks before compile, install and run. The compiler refuses unready flows.

**To add in the working version:** Easel's `continuation_worker_required`-style check for `continueThreadOf` (a path that reaches the node before the referenced node ran falls back to a new thread today), a warning when an `end` is reachable from inside a parallel branch (see 5.3), an estimate of agent steps per run (loop bounds times agents), and per-provider checks against `orchestrator_capabilities` (model offered, options valid).

## 5. Runner semantics

### 5.1 Walk

`fork(targets, message, path)` runs each target's branch; with more than one target they run in `Effect.all(..., { concurrency: "unbounded" })` with paths `path.i`. A branch (`walk`) follows single edges sequentially until it reaches a join (returns an arrival), an end (records the end step, returns an arrival), an exit with no wire (dead branch), or an exit with several wires (nested fork).

### 5.2 Joins

After a fork's branches return, any join whose distinct source nodes have all delivered fires: it consumes one arrival per source (first in, first out), records its step, and continues from its `output` edges within the same fork. Joins not satisfied at a fork are passed up to the enclosing fork. At the top level, a join still waiting stops the run (`join "<name>" never got input from every source`). This gives correct results for structured fork/join, nested forks and loops through joins. Unstructured joins (sources from different forks) also work as long as all sources arrive before the top level returns.

### 5.3 Endings

The first `end` arrival in branch order is the run result `{ ending: <end node id>, message }`. In v1 reaching an end does not cancel sibling branches; they run to completion (Easel cancels them). The working version should race: use `Effect.raceAll` on "first end reached" against the branch set and interrupt the rest, which T3 turns into stopped agent turns.

### 5.4 Loops and conditions

A wire back to an earlier node is a loop. A condition counts its arrivals per run (`fromVisit`) and can match the incoming message (`matches`, a regex). Rules are checked in order; `otherwise` is last. The implement chain uses "3rd verification failure -> Build is stuck (human)" and "2nd review round with findings -> go on to the PR draft".

### 5.5 Agents, threads and delegates

- Each agent visit is one T3 `agent` step: a real thread (hidden from the sidebar by T3, opened from the canvas through its `threadId`), with the node's model, mode, workspace and runtime mode, or the flow defaults.
- `continueThreadOf: <node>` continues that node's latest thread (T3 `thread` option). Pointing a node at itself keeps context across loop visits (the implement chain's Build does this, so fixes land in the same conversation).
- Models are any T3 provider instance and model, including `acpRegistry_github_copilot` / `gpt-6.1-terra` (Copilot Terra) for the review axes.
- **Delegates:** `delegate_task` is a tool for agents inside threads, not an engine primitive, so the runner does not call it. Parallel "delegates" are parallel agent nodes. An agent node's prompt can still ask its agent to use `delegate_task` itself.
- Failures: a failed agent pauses the run for a person (T3 behavior); a dead turn is retried once by T3. The working version should expose `agent.try` as an optional `failed` exit on agent nodes.

### 5.6 Human steps

`ask` puts the question in T3 (Workflows page, `t3 workflow questions`, mobile) and on the canvas. Answers from the canvas go through the Flows server, which checks the choice and any required reason, then runs `t3 workflow signal '{"choice","reason"}' --run <id> --wait <step>`. On timeout the node takes its `timeout` exit when wired, otherwise the run stops.

### 5.7 Run log and checkpoints

- Checkpoints are T3's journal (`workflow_steps` in T3's state DB). A run survives a T3 restart and resumes from the last completed step.
- The Flows server appends a local log for every T3 run it watches: `runs/t3/<runId>/log.jsonl` in the data folder (status and step statuses on change).
- The Flows server watches every open run for notifications. On start, after its first check of the T3 CLI, it watches the runs that are still open again. Every 30 seconds it looks for open runs it does not watch yet, and asks T3 again if it did not answer.
- Simulated runs write `runs/<runId>/run.json` (same shape as `t3 workflow show --json`) and `runs/<runId>/log.jsonl` (`run_started`, `step_started`, `step_completed`, `step_failed`, `run_ended`). Rerunning with the same run id replays the journal.

### 5.8 Versions

T3 replays runs by step name, so a changed body under the same version would corrupt open runs. The generated file carries a hash of the compiled behavior (layout excluded). Install compares it with the installed file and raises `version` when behavior changed. Overwriting the old version retires its open runs, so install refuses a changed flow while T3 has open runs of it, or cannot be asked, unless forced (`agentflows install <flow> --force`, or `force: true` in the request). The editor has no force option yet. Starting a T3 run installs first, and `compile <flow> --out <file>` over a changed file asks T3 itself (`AGENTFLOWS_T3_CLI`), both under the same rule. The check asks T3 each time, so a T3 that stopped after start refuses too. **Gap:** a forced install still overwrites the old version, so open runs of it show as "retired". The working version must keep earlier versions in the generated file while T3 reports unfinished runs of them (`t3 workflow list --json` filtered by workflow and version), as T3's own rules require.

## 6. Editor and run canvas

- **Stack:** React 19.3, @xyflow/react 12.12.1 (pan, zoom, handles, edge drawing, selection, delete, minimap), elkjs 0.12.1 (layered, left to right, orthogonal; options taken from Easel's MIT `flow-layout`; DFS model order so correction loops route backwards). Built with Vite 8.3. No other UI library.
- **Home:** flow cards, a "new flow" field, the run list (simulated and T3 runs) with live status.
- **Editor:**
  - **Palette:** seven block kinds. Drag (HTML5 drag and drop) onto the canvas, or double-click to add at the centre.
  - **Wiring:** each exit is its own output handle, so an edge carries the exit id, and the Flow input pin wires the `start` list. Backspace or Delete removes a selected node or edge.
  - **Inspector:** shows per-kind fields (prompt, model picker, plan mode, continue-thread, exits and choices with "reason required", condition rules, subflow picker, timeouts) and flow settings (name, description, project, inputs). Renaming an id rewires its edges.
  - **Top bar:** Ready badge, Auto-arrange, Save, Install in T3, and Run (simulate, or run in T3 when connected).
- **Run canvas (read only, live):**
  - **Data:** the same node renderer, fed by SSE from the server, which polls `t3 workflow show` (1.5 s) or the sim journal (0.4 s).
  - **Status:** each node gets a badge (Working, Needs you, Done ×N, Problem) and a halo. Taken exits are bold and their edges green; the others are dimmed.
  - **Inspector:** shows the run status and result ending, open questions with answer buttons (reason box, required-reason enforced), each visit's output, thread id and command output, and a subflow drill-down into its child run.
- **Theming:** CSS variables named after T3's colour roles (`--background`, `--card`, `--primary`, `--chart-1..6`, ...), light and dark via `prefers-color-scheme` (T3's Browser panel follows the app appearance). The working version should read the active T3 theme (`t3 theme show` or `t3_theme_read`) on the server and inject it.

**Next for the editor:** undo and redo, copy and paste, a model list from `orchestrator_capabilities`, prompt templates with autocomplete for `{{nodes.*}}`, edge labels, grouping subflows inline (Easel's expanded preview), keyboard wiring, and viewport culling past about 200 nodes.

## 7. T3 integration

| Need | Mechanism (verified on an isolated T3 build unless noted) |
| --- | --- |
| Run a flow | Write `flow-<id>.ts` into the T3 workflows folder (`T3CODE_WORKFLOWS` or `<T3 home>/workflows`); T3 reloads it. `t3 workflow start flow-<id> --input <json> --key <k> --json`. The server retries for up to 60 s while T3 has not registered a just-written file. |
| Read state | `t3 workflow show <run> --json` (run plus steps; no ask payload), `t3 workflow questions --json` (ask payloads with `choiceDetails`), `t3 workflow list --json`. |
| Answer a Human step | `t3 workflow signal '<json>' --run <id> --wait <step>`. |
| Show the UI | Browser panel: `preview_open { target: { kind: "environment-port", port: 4747 } }` (used for every screenshot here), or a `t3.json` script with `previewUrl`. |
| Agent threads | T3 creates them per agent step; the step's `threadId` identifies the thread. An agent's `project` folder must already be a registered T3 project (found live: otherwise the step pauses with "No project is registered at ..."). The server runs `t3 project add <folder>` before each start and ignores "already added". |
| Auth | The `t3` CLI mints a local session from the T3 home, so no OAuth is needed on the host. Remote access would use `/mcp` with OAuth and the `t3_workflow` tool (not built). |

Prerequisite on Adam's machine: Settings, Labs, Workflows on. The prototype never touches `~/.t3`. It ran against a T3 server built from source with its home in `research/t3home` (`scripts/serve-isolated.sh`, `research/notes-t3-build.md`).

**Upstream path (optional, later):** propose to T3 that a workflow may declare a static graph (nodes, edges, step-name mapping) and that `WorkflowRunFeed` renders it. The Flows compiler already produces that graph, so the custom canvas could then live in T3 itself.

## 8. The four flows

1. **Implement chain** (`implement-chain`): Plan (Opus, plan mode), then Human "Implement it?" (implement / revise with reason, which loops back to Plan / abandon), then Build (Opus, keeps its thread across fixes), then Verify (command, `npm test` by default), then the Two-axis review subflow. Findings loop back to Build at most once; a clean review goes to Draft PR text (pr-body skill, draft only). Then Human "Approve commit, push and PR?", whose endings are Approved to ship, Rejected or Abandoned. Verification failing 3 times, or Build reporting blocked, goes to Human "Build is stuck". Nothing in the flow commits, pushes or opens a PR (D8).
2. **Two-axis code review** (`two-axis-review`): a command step reads the change first, with `gh pr view` and `gh pr diff` when `pr` is set and `git diff <base>` plus `git status` otherwise, so no agent picks the source (#81). It refuses a `pr` that is not a PR number or link and a `base` that starts with `-`, and gets both as `{{input.x|sh}}`. Output over 7,000 characters is cut with a `[cut: ...]` line naming a temp file that holds all of it; every reviewing step gets the change and reads that file when the line is there. The axes get the change as their incoming message, so a calling flow's message does not reach them. Standards and Spec reviewers then run in parallel on Copilot Terra (`acpRegistry_github_copilot`, `gpt-6.1-terra`, high effort). Each feeds its own claim-checker (Opus, D7). A join then feeds the merged report, which keeps the two axes in separate sections and never reranks across them. Its endings are Clean and Has findings. A change that cannot be read stops the run. Read only. `shortcut: the read leaves its temp file behind, delete it when runs get a temp folder of their own`.
3. **Verify a ticket** (`verify-ticket`): a Terra verify step reads the PR and the Azure work item (read only) and builds a device checklist. A Device pass follows, using the isolated-device skill with a simlock lease, and reports passed / failed / skipped. A Report step then separates Passed, Failed and Skipped.
4. **Morning digest** (`morning-digest`): PRs, the Azure board and bugs are gathered in parallel (Terra, read only), then joined, then written up as a digest (Opus). A Human step picks the day's focus, with four choices and a reason.

Hard boundary in every review, verify and digest prompt: read only on GitHub and Azure; never post, comment, change state, push or create.

## 9. Security and safety

- The server binds to 127.0.0.1 only. There is no auth: anyone on the machine can answer questions, which matches T3's local CLI trust. Add a per-session token before exposing it remotely.
- Install refuses `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`.
- `command` nodes run shell commands with the server user's rights. Commands come from flow files Adam writes; treat flow files as code.
- Agents run with the node's or project's runtime mode. Read-only flows rely on prompts plus the agent's runtime mode; the working version should default review and verify nodes to `approval-required` or a read-only sandbox where the provider supports it.

## 10. Open questions (defaults in use, all unconfirmed)

1. Enable Workflows (Labs) on Adam's real T3, or keep a separate T3 home? Default: separate home until Adam decides.
2. Claim checks on Opus or on Terra? Default: Opus (D7).
3. Should reaching an ending cancel parallel siblings (Easel does)? Default in v1: no; spec says yes for the working version.
4. Should the implement chain commit and open a PR after approval (as a later step), or always stop at approval? Default: stop (D8).
5. Where flows live: settled by `docs/per-project.md` (D-pp-4): built-in examples, personal flows in the data folder, and a project's `.agentflows/flows`.
6. Device pass: run on a leased headless simulator (automation) or a visible one (logins that need a person)? Default: leased, with those items reported as skipped.
7. Upstream a graph view to T3 instead of keeping a separate canvas? Default: separate canvas now, propose upstream later.

## 11. Findings from the live runs

- Agent `project` folders must be registered T3 projects (now handled by the server; section 7).
- Review of a PR in a sandbox clone needs the base commit: a `--depth 1` clone left two Standards claims "unverifiable". Fetch the PR base (`git fetch --depth 50 origin <base>`) before the run, or review through `gh pr diff` only.
- Live agent steps on this machine took 6 to 25 minutes each under heavy load, so a full implement chain with one review loop takes hours. Fine for a durable engine; the canvas and T3's Workflows page both show which step is running.
