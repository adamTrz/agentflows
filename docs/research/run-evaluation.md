# Evaluating runs and improving flows: research

**Question.** How can Flows help its users judge their runs and improve their flows? "Improving" covers the flow file, step prompts, the skills steps use, agent and model choice, and the checks between steps.

**Constraint.** No run data leaves the user's machine. No hosted service, no traces sent to a third party. A self-hosted tool counts only if it runs fully on the user's machine.

**Answer: build it into Flows.** Most of the signals are already in the run folder. The missing pieces are small: a verdict from the person, a summary of each run, and a way to tie runs to the flow version they ran. The judge and the retro are flows the user runs on their own agent CLI, so no new service is involved. A self-hosted tracing tool (Langfuse, Phoenix) adds a trace viewer and an experiments UI. It doesn't know what a flow, an exit or a Human step is, it doesn't edit flows, and it means a second app with its own store. An optional OTel export can come later as an escape hatch.

Usage and cost history is #430. This note covers cost only as an input to evaluation.

Sources: this repo at `main` (`ce2273b`), its issues, and the public docs and repos cited inline. Read only: nothing was built or run.

## 1. What a run records today

### 1.1 Signals already there

A runner run's folder (`<data>/runs/<id>/`, SPEC section 6) holds:

| Signal | Where | Notes |
|---|---|---|
| Flow version | `start.json` `hash`, `workflow.ts` snapshot (`src/runner/runner.ts:61-78`) | The hash covers compiled behavior and skips layout, so it identifies a flow version for comparisons. |
| Inputs, start brief, origin | `start.json` (mode 0600) | The task the run was given. |
| Run status and ending | `run.json` `run.status`, `run.result` (`src/model/run.ts:71-89`) | `completed` only says that the run reached *an* ending, not that it went well (see 1.2). |
| Step outcome and message | `run.json` `steps[].status`, `.result` (`{exit, message}`) | The exit an agent picked, such as `Has findings` or `Clean`. |
| Attempts and failures | `steps[].attempts`, `/attempt-<n>` and `<attempt>/outcome` step names (SPEC 3.3) | Retries, and failed exits taken. |
| Loop visits | step names `build#2`, `build#3` (SPEC 3.3) | How many fix rounds a loop took. |
| Human answers | the Human step's choice and reason (SPEC 3.2) | Rejections with reasons are the strongest evidence of a bad step (`docs/retro.md`). |
| Permission questions | `<step>/permission-<n>` steps; `permission_requested` and `permission_answered` in transcripts (`src/runner/acp.ts:317-345`) | Who answered (a person, the runner, or the mode), and how long the person took. |
| Check results | command steps: exit code, output tail, `$ <command>` (SPEC 3.2) | Tests, lint and verify scripts inside the flow. |
| Time | `startedAt`, `endedAt` per step; `step_queued` while waiting for an agent slot (`src/runner/host.ts:361`) | Agent time, queue time, and time waiting on a person. |
| Tokens and cost | `steps[].usage`, summed over attempts (`src/runner/host.ts:378-412`); cost only where the agent reports it | #381 shows totals per run; #430 adds history. |
| Agent and model | `steps[].ran`: agent, model asked for, model reported, substitution, options dropped (`src/model/run.ts:61-69`) | Enough to compare agents and models. |
| Transcripts | `steps/<step>.jsonl`: prompts (including the up-to-two correction prompts, `src/runner/agent.ts:103`), tool calls, agent messages, `submitted`, `late_result`, `resume_failed` | The raw material for a judge or a retro. |
| Produced files and links | `Produced:` lines in messages (SPEC 3.2) | Files written, PR links. |
| Retries, hand-offs, child runs | `<data>/runs/retries.json`, `handoffs.json`, `parentRunId` | What happened after the run. |
| Agent answers as a fixture | `agentflows sim save <run>` (SPEC 6) | Turns a real run into a sim script, so the graph can replay for free. |

A T3 run has much less here: its record lives in T3's database, and the run folder holds only `handoffs.json`.

### 1.2 What's missing to judge a run

1. **Whether the run was good.** A run that reaches `Not pushed`, `Has findings` or `Still failing after 3 rounds` is `completed`. Nothing marks which endings count as success. The flow author knows, but the flow file has no field for it.
2. **The person's verdict.** Human-step reasons are verdicts on one step, given while the run waits. Nobody records a verdict on the whole run afterwards, such as "the PR needed a rewrite".
3. **What happened after the run.** The implement chain stops at approval (D8). Whether the PR was merged, reverted, rewritten, or had CI fail later isn't recorded. The `Produced:` PR links and `agentflows checks` could read it later, read only.
4. **Size of the change.** The diff stat of the worktree isn't stored, and the sweep removes idle worktrees (`docs/retry-and-cleanup.md`).
5. **Which skill text was used.** A step records which skills it declares, not the content or hash of the skill files it read. A skill edit changes behavior without changing the flow hash.
6. **One summary per run.** Each signal above has to be dug out of `run.json` and the transcripts. There's no computed "scorecard" that a list, a comparison or a judge can read.

## 2. Ways to evaluate

### 2.1 Deterministic checks

These are cheap, repeatable and need no model.

- **Inside the run.** Command steps already gate on tests and lint. Their results are in the journal.
- **Run facts.** A pure function over `run.json` and the transcripts gives: the ending, failed attempts, correction prompts, loop visits per node, Human rejects with their reasons, permission questions and how long they waited, time per step, tokens, and the model per step. This is the base every other method below reads.
- **After the run.** Facts read from outside the run, read only: whether the PR was merged and CI's state (`agentflows checks`), and the diff stat if the worktree is still there.

### 2.2 Human ratings in the UI

A rating on the run page: good, bad or mixed, with an optional note, and optionally one per step. It's the cheapest strong signal, and it's the ground truth that a judge is checked against. Human-step reasons count as step ratings already.

Store it next to the run, in the data folder. The run-folder files that resume reads are a one-way door (`docs/agents/merging.md`, One-way doors). A sibling store like `<data>/runs/retries.json`, or a new file that resume never reads, keeps the rating off that door. That's for the ticket to settle.

### 2.3 An LLM judge through the user's own agent CLI

The judge is a flow, the same way the retro is (`docs/retro.md`). It's an agent step that reads the run's facts and messages (and transcripts, if asked), scores it against a rubric, and submits the score as its exit (`pass`, `partial`, `fail`) with reasons as its message. It runs on an agent the user already has, through the runner, so no API key, SDK or service is added. The data goes to the same model provider the run itself already used.

Caveats:

- Use a different model than the one that did the work, as claim checks already do (D7, now SPEC 12, question 3; see `docs/adr/README.md`). A different model can mean a different provider; see section 5.
- Calibrate the judge against human ratings before trusting it. Report its agreement rate.
- A judge costs a full agent turn per run. Run it on demand or on a sample, not on every run.
- The run's messages contain text from tickets and PRs. Run the judge in `approval-required` with no write tools (D14).

### 2.4 Comparing runs over time and A/B

- **Over time.** Group a flow's runs by flow hash and show the run facts per version: share of good endings, mean fix rounds, Human rejects, tokens and time. This uses the same aggregation as #430. When a flow edit lands, its effect shows up as a new row.
- **A/B.** Run two flow versions on the same inputs, each in its own worktree. Agents aren't deterministic, so one pair proves little. It takes several runs per side, which costs real tokens and agent slots (3 shared, SPEC 6), and the machine-safety rule allows one test-running run at a time (`AGENTS.md`, Machine safety). So A/B is something a person starts on purpose, with a run count and a budget (#386), not a default.

### 2.5 Replaying a local dataset

An eval set is a folder of cases. Each case has inputs, a fixed base ref for the project, and the checks that define success: a command that must pass, an ending that must be reached, and optionally a judge rubric. `agentflows eval <flow> <cases>` runs each case in a worktree at its base ref, then writes a results table per flow hash.

Two layers:

- **Graph regression, free.** `sim save` already turns a good run into a sim script. Replaying it after a flow edit checks routing, conditions, templates and command steps, and spends no tokens. It doesn't test the prompts, because the agent answers are fixed.
- **Agent eval, costs tokens.** Real agents on the cases. This is the only way to measure a prompt, skill or model change.

Where cases live: a project's `.agentflows/evals/` (committed, so a team shares them) or the data folder (personal). Project eval files are code in the trust sense, since they hold commands, so they join the trust list (SPEC 11).

## 3. From evaluation to improvement

### 3.1 Retro

`docs/retro.md` already specifies the first step: a **Retro** button that writes the run's detail to `<data>/runs/retros/<runId>/run.json` and starts a one-step `retro` flow. That flow writes proposals with a target file, the exact change, evidence and the signal it should reduce. It is read only. This research adds three things:

1. Feed it the run facts (2.1) and any rating (2.2), so it starts from the verdict and not only from raw steps.
2. Name the levers it may propose, and the evidence each one needs:
   - **Prompt edit**: a node's `prompt`, when its step was rejected or corrected.
   - **Check edit**: add or tighten a command step, when a problem got past every check to a person.
   - **Skill edit**: a project skill, when the same mistake appears across steps that use it.
   - **Model or agent change**: a node `model` or a substitution, when a step fails on capability (retries, correction prompts) and not on instructions.
   - **Graph edit**: a retry, a `failed` exit, a loop bound, or a Human step moved or removed, when people always answer the same way.
3. Output proposals as patches as well as prose: a unified diff against the flow file or the target file, so they can be applied mechanically.

Later, a **multi-run retro** reads the facts of the last N runs of one flow version and finds the patterns no single run shows.

### 3.2 Reviewing and applying edits

Nothing is applied by itself. That keeps D8's spirit, and a flow edit changes how later runs behave.

- **Flow edits** open in the editor as a personal-layer copy (or in place for a personal flow), with the diff shown. The person saves or discards. Readiness runs as usual.
- **Project files** (skills, `AGENTS.md`, project flows) come as a patch to apply with `git apply`, or carried into the person's own agent through Continue in… (D23).
- **Closing the loop.** The next runs carry the new flow hash, so the comparison in 2.4 shows before and after. A retro proposal records the hash it targeted, so the page can say "proposed by the retro of run X".

## 4. Self-hosted tools

### 4.1 Langfuse (self-hosted)

- **What it needs.** Two app containers (web, worker) and four stores: PostgreSQL, ClickHouse, Redis or Valkey, and S3-compatible blob storage (MinIO in the compose file). The repo's `docker-compose.yml` defines `langfuse-worker`, `langfuse-web`, `clickhouse`, `minio`, `redis`, `postgres` and an optional `langfuse-ai-gateway`. Sources: [architecture](https://langfuse.com/self-hosting), [`docker-compose.yml`](https://github.com/langfuse/langfuse/blob/main/docker-compose.yml).
- **Size.** The scaling page lists minimums of 2 CPU and 4 GiB each for web, worker and Postgres, 1 CPU and 1.5 GiB for Redis, and 2 CPU and 8 GiB for ClickHouse ([scaling](https://langfuse.com/self-hosting/configuration/scaling)). Those figures are for deployments, but the six-service stack is the same on a laptop.
- **Network.** Self-hosted Langfuse sends anonymized usage telemetry by default. `TELEMETRY_ENABLED=false` turns it off on OSS, and `LANGFUSE_DISABLE_SIGNUP_ONBOARDING=true` stops the browser's newsletter call ([telemetry](https://langfuse.com/self-hosting/security/telemetry), [hardening](https://langfuse.com/self-hosting/configuration/hardening)). Images pulled from `docker.langfuse.com` record the pull; Docker Hub works without that ([containers](https://langfuse.com/self-hosting/deployment/infrastructure/containers)).
- **License.** MIT, except the `ee/` directories ([LICENSE](https://github.com/langfuse/langfuse/blob/main/LICENSE)). "All core Langfuse features and APIs are available in the open-source edition without a license key" ([license key](https://langfuse.com/self-hosting/license-key)).
- **Ingest.** An OTLP endpoint for any OpenTelemetry SDK, GA since 3.22.0 ([versioning](https://langfuse.com/self-hosting/upgrade/versioning)).
- **Evals.** Its LLM-as-judge runs in the worker against an LLM provider the user configures ([architecture](https://langfuse.com/self-hosting)). That means API keys and a direct provider call, not the user's agent CLI.

### 4.2 Arize Phoenix

- **What it needs.** One container (`docker run -p 6006:6006 -p 4317:4317 arizephoenix/phoenix`), with SQLite in `PHOENIX_WORKING_DIR` or an optional PostgreSQL ([docker](https://github.com/arize-ai/phoenix/blob/main/docs/phoenix/self-hosting/deployment-options/docker.mdx)). OTLP over HTTP at `:6006/v1/traces` and over gRPC at `:4317`.
- **Network.** It makes public-internet calls by default (telemetry, fonts, update check, a daily price fetch). `PHOENIX_ALLOW_EXTERNAL_RESOURCES=false`, `PHOENIX_TELEMETRY_ENABLED=false` and `PHOENIX_ALLOWED_PROVIDERS=NONE` turn them off ([network security](https://github.com/arize-ai/phoenix/blob/main/docs/phoenix/self-hosting/security/network-security.mdx)).
- **License.** Elastic License 2.0 ([LICENSE](https://github.com/Arize-ai/phoenix/blob/main/LICENSE)). That's fine for a user running it locally, but Flows couldn't bundle and redistribute it as a managed service.
- **Evals.** Datasets, experiments and LLM classifiers, all calling a model provider's API directly ([evaluations](https://github.com/arize-ai/phoenix/blob/main/docs/phoenix/get-started/get-started-evaluations.mdx)).

### 4.3 What they'd add, and what they'd cost

They'd add a mature trace viewer, a UI for comparing experiments, annotation queues, and dataset management.

They'd cost:

- **A second app.** Docker for both; Langfuse needs six services. Flows today is `npm i` plus `serve`.
- **A second copy of the data.** Prompts and code end up in another store, with its own retention, deletion and network defaults to harden.
- **A mapping.** Runs, steps, exits, Human steps and subflows become generic spans. Their UIs don't know what a fix loop or a `Has findings` ending means.
- **A different judge path.** Their judges call provider APIs with keys, not the agent CLI the user already has.
- **No improvement half.** Neither tool edits a flow, a prompt or a skill. The retro (3.1) is the part that pays off, and it has to be built in either way.

### 4.4 Optional OTel export

The OpenTelemetry GenAI conventions now have an operation for this shape: `invoke_workflow`, "when the application defines the control flow", next to `invoke_agent` and `execute_tool`. Token counts are `gen_ai.usage.input_tokens` and `output_tokens`. Message content (`gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`) is opt-in. The status is **Development**, so names may still change ([agent spans](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md); the conventions moved out of the main semconv repo).

Claude Code already exports its own OTel metrics and events to a local endpoint (`CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317`), with prompt text off unless `OTEL_LOG_USER_PROMPTS` is set ([monitoring](https://code.claude.com/docs/en/monitoring-usage)). Its tracing is beta. The Copilot CLI page doesn't mention OTel export ([Copilot CLI](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli)).

**Verdict: worth it later, not first.** Make it an export from the journal after the run (`agentflows export otel <run> --endpoint <url>`), not live instrumentation in the runner. That way it doesn't touch the run-folder door, it's opt-in per call, and it sends only to a loopback endpoint. A non-loopback endpoint is out unless the owner later decides otherwise, since no run data may leave the machine. Send no content by default, mirroring the conventions' opt-in. It's for users who already run Phoenix or a local collector. Flows shouldn't depend on it.

## 5. Privacy

- **Where the data lives.** Ratings, run facts, judge results, retros and eval results go in the data folder, next to the runs (`<data>/runs/…`), with the same rights as the run folder (`start.json` is 0600 today). Eval cases go in the project or the data folder, as the user chooses.
- **What stays local.** Prompts, transcripts, diffs and code never go to a Flows service, because there is none. A judge or retro step sends run text to the model provider of the agent it runs on. When the judge runs on the same agent CLI and account as the run, that is the same party the run already used. A judge on a different model may mean a different provider, so the Start dialog shows it and the person chooses. The judge's agent and model show in the Start dialog like any step.
- **Problem reports.** Report a problem (D26) never includes ratings, judge output or retro text. Its scrubber and its no-prompts rule stay as they are.
- **Exports.** Only on an explicit command, to a loopback endpoint only, with no content by default.
- **Deletion.** Deleting a run (#384) deletes its ratings, facts, judge results and retros too.

## 6. Recommendation

**Build it in.** Flows already has the journal, the transcripts, a runner that drives the user's agents, and flows as the unit of work, so a judge and a retro are just flows. Self-hosted tools add viewing polish, but they add Docker, a second data store, a key-based judge, and no way to turn findings into flow edits. Keep an optional OTel export as the bridge for people who want one.

## 7. Phased plan

1. **Smallest useful step: run facts and a rating.** A pure `runFacts(detail, transcripts)` and a scorecard on the run page: ending, failed attempts, correction prompts, loop visits, Human rejects with reasons, time waiting on a person, tokens, model per step. Add a good, bad or mixed rating with a note. Also `agentflows facts <run> --json`. It changes no format and no runner code, and everything later reads it. `agentflows facts` is a new CLI command, so that part is a one-way door the owner merges; the scorecard and rating can ship first as a two-way PR.
2. **Retro.** Build `docs/retro.md`, feeding it the facts and the rating, with proposals as patches and the levers in 3.1.
3. **Per-version comparison.** In the Usage tab, or a Flow page next to it, group a flow's runs by hash: good-ending rate, rating, fix rounds, rejects, tokens. Share the aggregation code with #430.
4. **Success endings, and after-run facts.** Let an End node say whether it is a success (a flow-format change, so it's a one-way door). Read PR merge and CI state after the run, read only.
5. **Judge and eval sets.** A `judge` flow with a rubric input; `agentflows eval` over a local case folder; `sim save` cases for free graph regression; A/B as an eval of two flow versions with a budget (#386).
6. **Later.** The multi-run retro; the OTel export; skill hashes per step.

## 8. Candidate tickets

1. **Run facts**: a pure function over a run's detail and transcripts, plus `agentflows facts <run> [--json]`. Tested on recorded sim runs. The new command is a one-way door.
2. **Run scorecard on the run page**: show the facts from ticket 1 above the steps; link each fact to its step.
3. **Rate a run**: good, bad or mixed plus a note on a finished run, stored in the data folder outside the files resume reads; shown in run lists. If storage touches `src/server/runner-folders.ts` or `src/home.ts`, it's a one-way door.
4. **Retro button and flow**: build `docs/retro.md` as specced, with the facts and rating as extra inputs.
5. **Retro proposals as patches**: each proposal carries a unified diff and the flow hash it targets; the run page offers "Open in editor" for flow patches.
6. **Per-version view**: a flow's runs grouped by flow hash, with good-ending rate, rating, fix rounds, rejects, tokens and time; reuses #430's aggregation.
7. **Success endings**: an optional `outcome` (`success`, `failure`, `neutral`) on End nodes, used by facts and the per-version view. It changes the flow format and likely `src/model/flow.ts`, `src/model/run.ts` and `src/runtime/interpreter.ts`, so it's a one-way door the owner merges.
8. **After-run facts**: read PR merged, closed or open and CI state for a run's `Produced:` PR links, on demand, read only.
9. **Skill hash per step**: record the hash of each declared skill's file at step start, so skill edits show up in comparisons. Touches the run folder, so it's a one-way door.
10. **Judge flow**: a built-in `judge` flow (rubric input, read only, `approval-required`, a different model from the run's), whose result is stored like a rating; show judge versus human agreement.
11. **Eval sets**: `agentflows eval <flow> <cases>`, running each case in a worktree at its base ref, with a results table per flow hash. Cases count as code for trust, which extends the trust model (SPEC 11). One test-running case at a time. A new CLI command, so a one-way door.
12. **Graph regression from sim saves**: `agentflows eval --sim` replays saved sim scripts after a flow edit and reports changed endings. A new CLI flag, so a one-way door.
13. **OTel export**: `agentflows export otel <run>` as `invoke_workflow`, `invoke_agent` and `execute_tool` spans; loopback only, no content by default. A new CLI command, so a one-way door.
14. **Multi-run retro**: a retro over the last N runs of one flow version.
