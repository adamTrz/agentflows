# Flows v2: agent agnostic

Status: shipped in 0.2.x; kept as the v2 design record. [SPEC.md](../SPEC.md) describes the product as it is now, and its section numbers differ from the v1 spec cited below (`git show e642929:SPEC.md`). Decisions confirmed by Adam on 2026-12-02 (`v2/agent-agnostic/decisions.md`); the current plan and steps are in `v2/agent-agnostic/plan.md`, testing in `v2/agent-agnostic/testing.md`. Milestone 1 (runner core) is on main in `src/runner/`. Spike code and logs: `research/v2-spike/` on branch `origin/flows-v2` (not on main). Paths below that name `src/sim/fakeT3.ts` describe the code before milestone 1; that file is gone.

## 1. Goal

Flows must be usable by someone who has one coding agent and no T3. With T3, a flow keeps picking a provider per flow or per step, as today.

"Usable with one agent" means a person with only Claude Code, or only Copilot CLI, can:

- open the editor, build a flow and see readiness;
- run any flow, including flows written for another provider, and see it live on the run canvas;
- answer Human steps on the canvas;
- cancel a run, and have a run survive a restart of the Flows server;
- see per-step output, usage and what the run produced.

What may degrade without T3 is listed in section 6. Nothing degrades silently: each gap has a visible label.

## 2. Decisions

### D-v2-1. One agent interface: ACP. Claude Code through `claude-agent-acp`, Copilot through `copilot --acp`

Evidence (verified by the spike unless marked):

| Check | Claude (`claude-agent-acp` 0.113.0) | Copilot (`copilot --acp`, 1.0.117) |
| --- | --- | --- |
| Starts, `initialize`, `session/new` | passed | passed |
| Flows' own MCP server passed in `session/new` (`submit_output` tool) | passed, accepted on the first turn | passed, accepted on the first turn |
| Corrections needed | 0 | 0 |
| File edited in the sample repo | passed | passed |
| Usage in the `session/prompt` response | passed: input, output, cache read and write, total | passed: same fields plus thought tokens |
| `usage_update` (context used and size) | passed, plus cost in USD | passed, no cost |
| Model choice through `session/set_config_option` (`model`) | passed (`haiku`) | options listed; not set in the spike (no "mini" model offered, so it ran on `auto`) |
| Plan mode offered | `plan` in modes (verified, not used in a prompt) | `...session-modes#plan` (verified, not used in a prompt) |
| Effort option | `effort` (verified listed) | `reasoning_effort` (verified listed) |
| Cancel a running turn (`session/cancel` after 2 s) | passed, `stopReason: cancelled` at 2010 ms | passed, `stopReason: cancelled` at 2010 ms |
| Session survives a new agent process | passed with `session/resume` | passed with `session/load` (no `resume` capability) |
| Permission requests | none seen (agent default mode `auto`) | 2, auto-approved by the client |

Other evidence:

- The adapter exists and is current: `@agentclientprotocol/claude-agent-acp` 0.113.0, published 2026-11-27. The older `@zed-industries/claude-code-acp` and `@zed-industries/claude-agent-acp` are deprecated in its favour (npm). T3 itself recognises it as registry agent `claude-acp` (`research/t3code/packages/provider-acp-registry/src/server/adapter.ts:225`). This settles the earlier open question: a usable Claude Code ACP adapter exists.
- Claude Code 2.1.311 has no ACP flag of its own (`claude --help`). Copilot has `--acp` and a help topic for it.
- ACP v1's `PromptResponse` carries `stopReason` and optional `usage`, and `usage_update` is a session update (`research/t3code/packages/effect-acp/src/_generated/schema-v1.gen.ts:3482`, `:6586`). The previous gap "usage reporting" is closed for both agents.
- T3 enforces structured output the same way the spike did: a `t3_submit_output` tool and up to two correction prompts (`research/t3code/apps/server/src/workflows/workflowAgent.ts:375-412`). Flows copies that pattern with its own MCP server.

Rejected:

- **Native CLIs per agent (`claude -p`, `copilot -p`).** Both work (verified: `claude -p --json-schema` returned `structured_output`, `session_id`, usage and cost; `--resume <id>` kept context; `copilot -p --output-format json --session-id <id> --usage-output-file` returned JSONL events, the requested session id and token use). But Copilot `-p` has no schema flag, cancel means killing a process, and each agent needs its own parser. Two code paths for what ACP does in one. Kept as a fallback only if an adapter breaks.
- **Claude Agent SDK directly.** Claude only; the ACP adapter already wraps it (its dependency list). No gain over ACP.
- **Copilot Dynamic Workflows (`copilot workflow run`) as the engine.** Copilot only, experimental, and its state can be read only from the session that owns it (earlier investigation, not rechecked). Not checked further.

Consequence: any other ACP agent (Gemini CLI, Codex through an adapter, and the rest of T3's ACP registry) works through the same code with no extra backend, once listed in the agent config (section 4.3). Not checked live beyond Claude and Copilot.

### D-v2-2. Engine: keep one walker, two hosts

The graph walker (`src/runtime/interpreter.ts`) stays the single implementation of flow semantics. It already runs against two hosts: T3 and the Flows runner host in `src/runner/host.ts` (verified by reading: it uses only `workflow`, `step`, `agent`, `ask`, `invoke`, `title`, `stop`).

- **With T3:** compile and install as today. No change.
- **Without T3, or by choice:** the **Flows runner** (`src/runner/`, milestone 1). It provides the same seven primitives, journals to `.runs/<runId>/`, and calls an `AgentBackend` for `agent` steps.

The simulator becomes the runner with a `SimBackend` (answers from `sims/*.sim.json`). Tests then exercise the real runner, not a look-alike.

Rejected: a second engine with its own semantics (two walkers drift); generating per-agent scripts (no durability).

### D-v2-3. What the runner needs to be trustworthy

The old simulator lacked these. Each is required before the runner is offered for real work. Milestone 1 built 1 to 4, 6 and 7 for sim runs; 5 (agent sessions and command groups), 8 and 9 are plan steps 2 to 4:

1. **Atomic journal.** Write `run.json` to a temp file and rename. Append-only `log.jsonl` is the record; `run.json` is a cache rebuilt from it if it is torn.
2. **One owner per run.** A lock file `.runs/<runId>/lock` with pid and start time; a second runner refuses; a stale lock (dead pid) is taken over.
3. **Flow snapshot.** The compiled flow and its hash are saved in the run folder at start. Resume uses the snapshot, never the current file. This replaces T3's version rule (SPEC 5.8) with something simpler: an edited flow cannot corrupt an open run.
4. **Resume after a crash.** On server start, every run without `endedAt` and without a live lock resumes from its journal. Completed steps replay; a step that was `running` is redone. For an agent step, the runner first resumes the session (`session/resume` or `session/load`, both verified) and asks for `submit_output` without redoing the work; only if that fails does it start the step again. A redone agent step may repeat side effects (file edits); T3 has the same behaviour.
5. **Cancel.** Cancel interrupts the run's fibers, sends `session/cancel` to every open agent session (verified), and kills running command processes (process group). Status `cancelled`, reason kept.
6. **Timeouts enforced.** Node `timeout` applies; agent steps without one get a default (proposed 45 minutes, unconfirmed). On timeout: cancel the session; the step fails, the run pauses for a person, as T3 does. Replaces the "looks stuck" heuristic.
7. **Concurrency limit.** A semaphore on agent steps across all runs (proposed default 3, unconfirmed). Parallel branches queue; the canvas shows "Queued".
8. **Permission policy.** The ACP client answers `session/request_permission` from the node's `runtimeMode`: `full-access`, `auto`, `auto-accept-edits` approve; `approval-required` turns the request into a Human question on the canvas. Unknown requests are refused, not approved.
9. **Agent processes do not outlive the runner unnoticed.** Agents run as children; on runner exit they die, and resume (item 4) picks the session up again.

### D-v2-4. The seam: a session-level `AgentBackend`

The earlier proposal (`run(...) -> {sessionId, output, usage}`) puts the correction loop inside every backend. Since the corrections are prompts on the same session, the seam is one level lower and the loop lives once in the runner:

```ts
type AgentBackend = {
  id: string;                       // "claude", "copilot", "sim", or any configured ACP agent
  available(): Promise<{ ok: boolean; detail: string; models: string[]; modes: string[] }>;
  open(o: { cwd: string; model?: string; mode?: "default" | "plan"; effort?: string;
            resume?: string; mcpServers: McpServer[] }): Promise<AgentSession>;
};
type AgentSession = {
  id: string;
  prompt(text: string, signal: AbortSignal): Promise<{ stopReason: string; usage?: Usage }>;
  onUpdate(f: (u: SessionUpdate) => void): void;   // transcript, usage_update, permissions
  close(): Promise<void>;
};
```

Two implementations: `AcpBackend` (one per configured agent command) and `SimBackend`. Worktrees, asks, command steps, the journal and structured output stay in Flows.

## 3. Backend matrix

| | Claude Code, ACP | Copilot, ACP | Other ACP agent | Sim | T3 (unchanged) |
| --- | --- | --- | --- | --- | --- |
| Run agent steps | yes (verified) | yes (verified) | expected, not checked | yes | yes |
| Structured result | Flows MCP `submit_output` (verified) | same (verified) | needs MCP stdio support | script | `returns` |
| Model per step | config option `model` (verified listed and set) | config option `model` (verified listed) | if offered | n/a | provider instance |
| Plan mode | mode `plan` (listed) | mode `#plan` (listed) | if offered | n/a | `interactionMode` |
| Effort | `effort` (listed) | `reasoning_effort` (listed) | if offered | n/a | options |
| Tokens | yes (verified) | yes (verified) | optional in ACP | none | from T3's database today |
| Cost | USD in `usage_update` (verified) | premium requests only via CLI usage file, not over ACP (inferred) | varies | none | none |
| Cancel | verified | verified | required by ACP | yes | `t3 workflow cancel` |
| Continue a thread | `session/resume` (verified) | `session/load` (verified) | if `loadSession` | yes | `thread` |
| Skills | `~/.claude/skills`, project `.claude/skills` | `~/.copilot/skills`, `~/.agents/skills`, project `.github/`, `.agents/`, `.claude/skills` (verified from `copilot help skills`); not `~/.claude/skills` | varies | n/a | per provider |
| Open the session by hand | `claude --resume <id>` (inferred, not checked for adapter sessions) | `copilot --resume=<id>` (inferred) | varies | n/a | T3 thread |

Skills, verified on this machine: Copilot lists `investigate-first`, `grilling`, `isolated-device`, `code-review` (through `~/.agents/skills`), but not `pr-body`, which the implement chain's PR draft step names. That step runs on Claude today, so it works; moved to Copilot it would not.

## 4. Architecture

```
flows/*.flow.json
   |
   +-- compile --> T3 workflows folder --> T3 engine (when T3 is chosen)
   |
   +-- Flows runner (src/runner)
         walker (src/runtime/interpreter.ts, unchanged)
         journal + lock + snapshot in .runs/<runId>/
         steps: command (child process), ask (canvas answer file), invoke, title, stop
         agent --> AgentBackend
                     AcpBackend: spawn agent command, JSON-RPC over stdio
                       + Flows MCP server (submit_output, one per step)
                     SimBackend: sims/<flow>.sim.json
   |
Flows server (127.0.0.1:4747): editor, run canvas, run list, usage, notifications
```

### 4.1 Agent step in the runner

1. Resolve the agent (section 5) and the workspace: root, or a git worktree Flows creates (`git worktree add`, base ref from the node), removed only when the run ends and the worktree is clean.
2. `open` a session (or `resume` it for `continueThreadOf`), with mode, model and effort set through config options.
3. Start a per-step stdio MCP server exposing `submit_output` with the node's exits as an enum.
4. Prompt with the same brief the T3 compile uses, but "submit with `submit_output`" in place of the T3 wording.
5. No accepted result after the turn: up to two correction prompts, worded as T3's.
6. Journal `{ sessionId, result, usage, contextUsed, cost, transcript: steps/<name>.jsonl }`.

### 4.2 Run state on disk

`run.json` keeps the `t3 workflow show --json` shape the canvas already reads, plus `usage` and `sessionId` per step and `engine: "runner" | "t3"` on the run. The canvas code needs no new data path for run state.

### 4.3 Agent config

`agents.json` (per machine, gitignored like `.settings.json`):

```json
{
  "claude":  { "command": ["claude-agent-acp"], "aliases": ["claudeAgent"] },
  "copilot": { "command": ["copilot", "--acp"], "aliases": ["acpRegistry_github_copilot"] }
}
```

`aliases` map T3 provider instance ids, so existing flow files keep working unchanged. `modelArg` (Copilot: `--model`) names the command flag that picks the model, for an agent whose sessions offer no model option; Claude's sessions offer one. An entry in the file replaces the default's fields for that id, so `{ "copilot": { "command": ["/path/to/copilot", "--acp"] } }` keeps the aliases. `modes` names the agent's own setting per runtime mode, which the runner sets at session start: for `approval-required`, the session config option that makes the agent ask before it acts (Claude `mode` = `default`, Copilot `allow_all` = `off`). A setting the session does not offer or confirm fails the step before its first prompt, and so does `approval-required` with none. Any other runtime mode with no setting keeps the agent's default, as Claude and Copilot do. `env` is recorded in the run's `start.json` (owner-only), so a resumed run uses the env it started with. Flows detects which commands exist and whether a session opens (the readiness check below), and shows the result in Settings.

## 5. Model selection with one provider

A flow keeps `model: { instanceId, model, options }` per flow and per node. The runner resolves `instanceId` through `agents.json` aliases.

| Situation | Behaviour | What the user sees |
| --- | --- | --- |
| Provider available, model offered | runs as written | nothing |
| Provider available, model not offered | readiness warning; at start, pick another model of that provider (default: the agent's default) | "Copilot does not offer gpt-6.1-terra here. Run those 4 steps on: [auto]" |
| Provider missing, another one present | readiness warning, save and run allowed; the Start dialog asks once per missing provider and remembers the answer per machine | "This flow uses Copilot for 5 steps. You have Claude Code. Run them on: [Claude, opus]. Remember for this machine: [x]" |
| Options the target lacks (effort name differs) | mapped by meaning (`effort` and `reasoning_effort`); otherwise dropped | the step's inspector lists "dropped: reasoning_effort=high" |
| Two nodes meant to use different models end up on one (claim checks, SPEC 12 question 3) | allowed | readiness note: "Reviewer and claim checker run on the same model; the check is weaker" |
| No agent at all | flows without agent nodes run; flows with agents are refused at start | "No coding agent found. Install Claude Code or Copilot CLI, then reload." |

Rejected: silent fallback (the user would not know a review ran on another model) and refusing to run (makes most shipped flows useless with one agent). The substitution is recorded on the run, so the run canvas and Usage show the model that actually ran.

## 6. T3-only features, with and without T3

| Feature | Today (T3) | Without T3 | Label shown |
| --- | --- | --- | --- |
| Token usage | read from T3's `statev2.sqlite` (`server.ts:273`), tokens Claude only, context Copilot only | from ACP per step: tokens for both, context for both, cost for Claude (verified) | none; better than today |
| Linked PRs | T3 table `projection_thread_pull_requests` (`server.ts:294`) | PR URLs from "Produced:" lines and from messages (existing code path) | "PRs found in step output" |
| Cancel | `t3 workflow cancel` | runner cancel (section 2, item 5) | none |
| Install in T3 | button | hidden when no T3 CLI is configured; Run uses the runner | header: "Runs use the Flows runner", or "Runs use the simulator" when the agent config does not load (no T3 wording, #76) |
| Run listing | `t3 workflow list` plus `.runs/` | `.runs/` only (code exists for sim runs) | engine tag on each run |
| Run inputs for "About" | T3's database | `run.json` `input` (already written by the sim) | none |
| Open an agent's thread | T3 thread | transcript from `steps/<name>.jsonl` in the inspector, plus a copyable resume command | "Transcript (Flows)" |
| Answer from T3's Workflows page or phone | yes | no; canvas and notifications only | none |
| Project registration (`t3 project add`) | needed | not needed | none |
| Stuck detection (30 min, no change) | heuristic | real timeouts | "Timed out after 45 min" |
| Worktrees | T3 `workspace` | Flows creates them with git | none |
| Notifications, report window, outputs | Flows | unchanged | none |

## 7. Risks

1. **Adapter churn.** `claude-agent-acp` is at 0.113.0, published three days before this check, and was renamed once in November. Pin it; one contract test per agent on each upgrade.
2. **Agents read the user's own instructions.** In the spike, both agents followed Adam's global instruction files (Claude's reply used his "Not run" reporting style). Good for Adam; it also means a flow behaves differently per user. Flows does not try to isolate this.
3. **Permissions.** Claude's adapter defaulted to mode `auto` and asked nothing; Copilot asked twice. A runner that approves too much is the main safety risk without T3. Section 2, item 8 refuses unknown requests; review and verify nodes should default to `approval-required`.
4. **Resume after a crash repeats work.** Covered by item 4, but a half-finished agent turn may be redone.
5. **Dependency.** `claude-agent-acp` must be installed somewhere. Bundling it in agentflows is a dependency change (needs Adam's OK). The alternative is to ask the user to install it and only configure its command.
6. **Walker drift.** One interpreter, two hosts: the same test suite must run against the runner and the T3 compile output.
7. **Not checked:** other ACP agents, Copilot model switching over ACP, plan mode in a real prompt, `claude --resume` on an adapter session, a run over hours, a `kill -9` of the runner mid-step, Windows.

## 8. Milestones

Superseded by the steps in `v2/agent-agnostic/plan.md`; kept for the sizes. Sizes: S up to 1 day, M 2 to 3 days, L about a week.

| # | Milestone | Size | Done when |
| --- | --- | --- | --- |
| 1 | Runner core (done, on main): atomic journal, lock, snapshot, resume, cancel, timeouts, concurrency; `SimBackend`; sim tests moved onto it | L | all current tests pass on the runner; a kill and restart mid-run resumes |
| 2 | `AcpBackend`: JSON-RPC client, per-step MCP `submit_output`, two corrections, usage and transcript capture, permission policy | M | one agent step on Claude and on Copilot in a sample repo, journaled |
| 3 | Workspaces and threads: worktree creation and cleanup, `continueThreadOf` through resume or load | S | implement chain's Build loop keeps its context on both agents |
| 4 | Agent config and model selection: `agents.json`, detection, readiness warnings, Start dialog substitution, recorded on the run | M | `two-axis-review` runs with only Claude, showing the substitution |
| 5 | Server and canvas: engine choice, run list from `.runs/`, usage from the journal, cancel, transcript panel, Install in T3 hidden without T3, PR badges from output | M | every row of section 6 shows its "without T3" behaviour in a browser |
| 6 | Hardening and live proof: crash test, implement chain live with only Claude and with only Copilot, skill readiness note | M | both live runs end at "Approved to ship" with nothing committed |

Total: about 3 to 4 weeks of work.

## 9. Open questions for Adam

1. Ship `claude-agent-acp` as a agentflows dependency, or ask users to install it and configure its command? Default in this spec: configure, not bundle.
2. With T3 present, should the runner be offered too (per run), or should T3 always run flows when it is there? Default: T3 when configured, runner otherwise, with a per-run switch.
3. Default agent step timeout (proposed 45 minutes) and agent concurrency (proposed 3)?
4. Substitution: ask at start and remember per machine, as proposed, or write the mapping into the flow file?
5. Should `approval-required` permission requests become Human questions on the canvas (proposed), or just be refused?
6. Where flows live stays open from SPEC 10.5; agent-agnostic users without this repo make `~/.flows/` or a per-project folder more likely. Default: unchanged.
7. Skills differ per agent (Copilot lacks `pr-body` here). Add a readiness note when a prompt names a skill the chosen agent does not list, or leave it to the user?

Unconfirmed defaults: everything in sections 2 to 8.

Implement it?
