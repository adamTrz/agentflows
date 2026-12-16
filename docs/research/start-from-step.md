# Start a run from a given step: design

Issue: #387. Adam asked for this design on 2026-12-16. Status: decided; nothing built. Two questions about the later cut (`--output`) stay open in §6 until that cut is picked up. Revised after review 6369459908 on #470; Adam's decisions are in section 6.

**The first cut** (decision 2): `agentflows start <flow> --from <run>` and a **Run again from here** button. They rerun a stopped run from where it stopped, with the person's edits to the flow. `--at` (an earlier step) and edited outputs come later, if people ask; their design stays below, so the later tickets don't have to redo it.

Sources: this repo at `main` (`7621e09`; `src/` has since changed only in `cli.ts` and `facts-cli.ts`): `src/runtime/interpreter.ts`, `src/runner/host.ts`, `src/runner/runner.ts`, `src/sim/run.ts`, `src/server/cleanup.ts`, `src/runs/start-run.ts`, `src/runs/produced.ts`, `src/runs/run-facts.ts`, SPEC sections 3.3, 5, 6, 7.3, 8 and 9, and `docs/retry-and-cleanup.md` (Retry build).

## 1. Problem

A user built a large flow with many subflows over two days. To test a late step again as part of the flow, they had to rerun every step before it: every agent turn, every command, every Human answer. That costs time and tokens, and a late step gets tried only a few times a day. For example, implement-chain stops in the Two-axis review subflow after a 20-minute Build; the person fixes the review prompt, and the only way to run review again as a flow is a new run with a new plan, a new approval and another build.

What they want: start a run at a chosen step. The steps before it are not run again. Their outputs come from a past run, or are typed in, so `{{nodes.<id>.message}}`, `{{nodes.<id>.exit}}` and the incoming `{{message}}` still resolve at the chosen step and after it.

### What already exists

- **Continue in…** (SPEC 7.1) moves a finished run into a conversation in T3 Code, Claude or Copilot, where the person can redo the work by hand with an agent. Today it takes only completed runs and refuses stopped, cancelled and paused ones (a failed step pauses a run); #389 renames it to **Hand off…** and opens it to any run. It can't rerun the flow's later steps as a flow, with their checks and approvals; that is the gap this design fills.
- **Replay by step name.** Both engines journal each step's result under its name, and a replay returns the journaled result instead of running the step again (`journaled` in `src/runner/host.ts`; T3 does the same in its own database). Step names are a pure function of the graph and the journaled results (SPEC 3.3), so a resume walks the same path. The walker keeps no state of its own: `ctx.nodes`, `ctx.threads`, visit counts and condition arrivals are all rebuilt by walking the journal.
- **Retry build** (`docs/retry-and-cleanup.md`) starts implement-chain at Build by passing `message` (the approved plan) and `worktree` (the folder the failed attempt left) as payload. That is a hand-made version of "start from a step" for one flow: it works because implement-chain branches on whether `message` is empty.
- **The simulator** answers agent steps from a sim file at no cost, and `sim save` turns a finished run into one. So a run that reaches a late step can already be made without tokens; what's missing is starting there.

### What is hard about it

- **State outside messages.** Earlier steps change files: the worktree, commits, a branch. A late step usually needs those files, not only the earlier messages. Seeding messages without the worktree tests the step against the wrong tree. Nothing journals a commit per step, so the tree as it was at a given step can't be rebuilt.
- **Where the step sits.** A step can be inside a parallel branch (`review@1`), in a loop (`build#3`), or inside a subflow. Its name, the joins after it and the condition counts around it all depend on how the walk got there.
- **What the journal holds.** It holds step results, not node outputs, and their shape depends on the node kind (section 4.3).
- **Agent sessions.** A step with `continueThreadOf` continues an earlier step's session. If that earlier step is not run, there is no session of this run to continue.
- **Engines.** The built-in runner owns its journal (files in the run folder). T3 owns its journal in its own database, and Flows can't write to it.

## 2. Options

### Option A: rewind a past run (journal replay)

The new run starts with a copy of a past run's journal, cut at the moment the chosen step first started, and with the past run's payload. The walker runs the current flow from the top as on any resume: every step the copy holds replays from the journal, and the first step it doesn't hold runs for real. That is the chosen step, unless the flow changed earlier in the graph.

| | |
|---|---|
| Runner | Works. A change in the host, the start and the run-step readers; no change in the interpreter. Exact for parallel branches, loops, visit counts, condition arrivals and subflows, since the walk is the real one. |
| Simulator | Works once the sim backend is primed. `simBackend` picks an agent's answer by a per-node counter of the sessions it opened (`src/sim/run.ts:26-31`), and a copied step opens none, so without priming `sim --from … --at build#3` would give `build` the script's first answer, not its third. The start primes the counter with the number of copied agent attempts per node, retries included, across the run and its child runs (the counter is per script, so subflow runs share it). Commands run for real in the simulator (the sim script's `commands` field is declared in `src/sim/run.ts` but nothing reads it), so copied command steps need no priming. |
| T3 | Not as the engine: T3's journal is in its database and Flows can't seed it. T3 as a **source** needs a spike first (section 3). |
| Typed in | As edits over a past run, for agent steps (section 4.3), or through a sim run first. |
| Flow edited since the source run | Fine where steps keep their names, kinds and exits. The start checks every copied step against the current flow first (section 3). |
| Risk | Side effects are inherited, not repeated: commands before the cut don't run again, Human answers before the cut stand, and the worktree is as the source left it, which is the tree at the cut only for the default cut (section 3, Worktree). |

### Option B: seeded node outputs (payload)

The run's payload gets a reserved key, `seed: { at, message, nodes }`. The interpreter fills `ctx.nodes` from `seed.nodes` and starts the walk at node `seed.at` with `seed.message` as its incoming message, instead of at `flow.start`. "From a past run" becomes a way to fill the seed: each node's latest output before the chosen step. `worktree` goes in the payload as Retry build already does.

| | |
|---|---|
| Runner and simulator | Works, through an interpreter change. |
| T3 | Works: the payload goes through `t3 workflow start`. But the payload schema of every compiled workflow gains `seed` (`interpreter.ts:392-398`), so every installed flow's hash changes and `install` raises every version, retiring open T3 runs of each flow it reinstalls (SPEC 9). |
| Typed in | Natural: the seed is plain JSON a person or the Start dialog writes. |
| Position | Lossy. The walk starts at path `""` with fresh counts, so a step inside a parallel branch gets another name (`review`, not `review@1`), a join after it waits for sources that never arrive and stops the run, a condition's `fromVisit` counts restart at 1, and a node inside a subflow needs a nested seed. Each of these needs its own extra seed field. |
| Sessions | `continueThreadOf` a seeded node finds no thread and opens a new session. |
| Name clash | A flow with an input named `seed` can't take one, as `message` today. |

### Option C: mixed backend (sim before, real after)

One run, where agent steps before the chosen node answer from a sim file and those from it on run on real agents.

| | |
|---|---|
| Runner and simulator | Works, with a per-step backend switch in the host. |
| T3 | Not possible: T3 has no simulated agents. |
| Typed in | Natural, through the sim file. |
| Risk | Commands before the chosen step run again for real, and Human steps ask again: it saves tokens, not time or side effects. "Before the chosen node" is fuzzy in loops. |

C mostly solves cost, which the sim already solves. It's listed to be ruled out.

## 3. Recommendation

**Option A, on the runner and the simulator.** It reuses the replay both engines already depend on, so it is exact where B is lossy: parallel branches, loops, joins, condition counts and subflows all come out as in the source run, under the same step names. The interpreter, the compiled file and T3 versions don't change.

A start from a step with `mode: "t3"` is refused ("T3 keeps its own journal; a start from a step runs on the Flows runner"). T3 is optional (ADR-0001), and this is a tool for building flows, which happens on the runner and the simulator.

**T3 runs as a source wait for a spike.** The run and step frame of `t3 workflow show` matches `run.json`, but results come in more than one shape (the repo's readers already accept three: a string, `{value:{message}}` and `{message}`, `src/runs/produced.ts:6`, `src/handoff.ts:56-61`), and T3 journals a fallible attempt as `agent.try` plus `<attempt>/outcome` rather than a failed step inside an outcome (`interpreter.ts:109-129`). A spike on a real `t3 workflow show` decides whether the copy can be translated. Until then, a T3 source is refused.

Typed-in outputs are edits over a source run (`--output`, agent steps only). A person with no source run makes one with the simulator. If that turns out too roundabout in use, B can come later for that case alone, since the two don't conflict: B's seed would build a synthetic journal and go through the same path.

### The source

- **Which runs.** An ended runner or sim run (completed, stopped or cancelled) of the same flow id, any version. A running or waiting source is refused: its journal is still moving.
- **A paused source must be cancelled first.** A run that failed or stopped at a step is usually `paused`, which is open: `openRunFolders` keeps its worktree from the sweep (`src/server/cleanup.ts:114-130`), and the worktree guard below would refuse it. Letting the new run share the tree with a source that can still be resumed is worse: the resume would use the source's old snapshot (SPEC 6), so two different flows would work in one tree. So the start cancels a paused source as part of the new start (decision 3), with the reason "run again as `<new run>`", after its other checks pass and before the new run's first step. The CLI prints "Cancelled paused run `<id>`"; the Start dialog says so before the person starts. A running or waiting source is still refused.

### The cut

- **"Start at step X of run R"** keeps every step of R that completed before X's **first** `step_started` (a resumed step keeps its first `startedAt`, `host.ts:96`). In-flight siblings in other parallel branches, X itself and everything after are left out, so they run. An agent step with retries or a wired `failed` exit runs inside `X/outcome`, which starts before `X` (`interpreter.ts:120-128`); it is left out because it hasn't completed by the cut.
- **The default cut** is "everything R completed". That covers the common loop: a run stopped at step X, the person fixes X's prompt, and starts again from where it stopped.
- **Child runs.** The same cut, by time, applies to every child run of R, not only the one that holds X. A subflow step that was still running at the cut is not copied, so the parent invokes it again, and its child replays its own copied steps up to the cut. A subflow step that completed before the cut is copied whole, with its child folder. Child folders are `<runId>.<step>` with the step sanitised (`host.ts:460`: `impl#2` becomes `impl_2`), so the copies go under the new run id the same way.
- **Step grammar for `--at`.** A step name of the source run as SPEC 3.3 writes it (`build#2`, `review@1`). A step inside a child run is `<subflow step>::<step>`, repeated for deeper children (`impl::review#2`, `outer::inner::fix`). `::` is used because `/` already ends a step name's own suffixes (`/attempt-<n>`, `/permission-<n>`, `/outcome`, `/wait`), and `.` already occurs in branch paths (`@0.1`). A node id alone means that node's first visit at the top level.

### The payload

The new run starts with the source's whole payload: its inputs, `message` and `worktree` when it has one, and `start.json`'s `brief` and `origin`. That matters because `payload.message` is the first step's incoming message (`interpreter.ts:364`), and copied Human and condition steps pass their incoming message on (`:236`, `:270`): with an empty `message`, the text later steps read would change. When X is the first step nothing is copied, and the run is the source's start again with the current flow.

- `--input <id>=<value>` may override an input, except `project`, whose path the copied `worktree` step and agent sessions are tied to. Copied steps keep what they computed from the old value; the Start dialog says so next to each overridden input.
- `--brief` is refused with `--from`: the source's `message` is carried.

### The checks before the start

Every copied step's node must still exist with the same kind and, for nodes with exits, every copied exit must still be one of them. X's node must still be in the flow. Each failure is refused with the step and the reason named: a kind change would give the walker a result of the wrong shape and pause the run (`interpreter.ts:209`), and a removed exit would stop it (`:301-302`). A copied step whose node is gone is reported and left out.

What the start can't see: a graph change before X that makes the walk reach a step the copy doesn't hold. That step runs for real. The runner notes it on the run (`step_ran_before_cut` in the log, a line in the run summary: "`plan2` ran for real before `review`"), so the person sees the cut was missed.

### Worktree

The `worktree` step is journaled, so the copy replays its path, and the new run works in the folder the source left, with its files and commits. That folder is the tree at the cut **only for the default cut**: with an earlier `--at`, the steps the source ran after the cut have already changed it.

- **Default cut:** reuse in place.
- **Earlier `--at` on a run with a worktree** (decision 4, later cut): refused unless the person accepts the tree as it is: `--tree-as-is`, or a checkbox in the Start dialog. The refusal and the dialog list the source's steps after the cut that ran in that tree (agent and command steps), so the person sees what the tree already holds. The person can also reset the tree themselves with git first; Flows doesn't.
- **Guards:** refused when the folder is gone (the sweep removes idle clean ones after 7 days), or when an open run works in it. The open-run check reads both a run's `worktree` step and its `payload.worktree`, since a Retry build run has no `worktree` step (`interpreter.ts:339`).

### Sessions

Copied agent results lose their `thread`, so a later `continueThreadOf` opens a new session instead of continuing the source run's session. That loses the continuer's context silently, so the Start dialog names each step that would have continued a copied session and starts fresh instead.

### Readers of run steps

Copied steps are the source's work, not this run's. Each reader says what it does with them:

- `producedIn` (`src/runs/produced.ts`): skips them, so the run doesn't list the source's `Produced:` items as its own.
- `agentflows facts` and `report` (`src/runs/run-facts.ts`): skip them in `agentMs`, `personMs`, step times and usage; `visits` counts them, since they are visits of this run's walk.
- Usage history: copied steps carry no usage.
- `sim save`: includes copied agent answers, since a sim script needs every answer of the walk to replay it.

### Approvals after an edit

Decision 5 (later cut). An `--output` edit moves the cut back: every copied step that started after the edited step ended is dropped and runs again, approvals included. This is stricter than dropping only the copied Human steps after the edit: those other steps (a build, a review) were computed from the old text too, and keeping them would test X against a mix of old and new. The main use of `--output`, editing the step right before X, drops nothing.

## 4. Public shapes

These are the one-way doors: once a flow user or an agent builds on them, they stay.

### 4.1 CLI

```
agentflows start <flow> --from <run> [--at <step>] [--output <node>=<file|->[:<exit>] ...] [--input <id>=<value> ...] [--tree-as-is] [other start flags]
agentflows sim   <flow> --from <run> [same flags]
```

- `--from <run>`: the source run id. Its flow id must be `<flow>`.
- `--at <step>`: the step of the source run to start at (grammar in section 3). Default: after everything the source completed.
- `--output <node>=<file|->[:<exit>]`: section 4.3.
- `--tree-as-is`: accept the source's worktree as it is with an earlier `--at`.
- `--detach` works as today. `--brief` with `--from` is refused.

### 4.2 Run route

`POST /api/flows/<id>/runs` takes an optional:

```json
"from": {
  "runId": "run-implement-chain-20261216-101500",
  "step": "impl::review#2",
  "outputs": { "plan": { "message": "…", "exit": "approved" } },
  "treeAsIs": false
}
```

Everything but `runId` is optional; `inputs` overrides go in the usual `inputs` field. Refused with a 400, each with its own text:

| Refusal | Text (the contract is the reason, not the exact words) |
|---|---|
| unknown source | No run `<id>` in this data folder. |
| another flow | Run `<id>` is a run of `<flow>`, not `<this flow>`. |
| open source | Run `<id>` is still running. |
| T3 source | Run `<id>` ran on T3; a start from a step needs a Flows runner or simulator run. |
| T3 engine | T3 keeps its own journal; a start from a step runs on the Flows runner. |
| unknown step | Run `<id>` has no step `<step>`. |
| changed node | Step `<step>` was a `<kind>` step; node `<node>` is now a `<kind>` step. / Step `<step>` took exit `<exit>`, which `<node>` no longer has. |
| X gone | Node `<node>` is no longer in the flow. |
| worktree | The worktree `<path>` is gone. / Run `<other>` works in `<path>`. / Steps after `<step>` already changed `<path>`: `<steps>`. Accept the tree as it is (`--tree-as-is`) or pick a later step. |
| output | `--output` takes agent nodes; `<node>` is a `<kind>` node. / No copied step of `<node>`. / `<exit>` is not an exit of `<node>`. |
| project | `project` can't change in a start from a step. |
| brief | A start from a step carries the source's message; `--brief` can't be added. |

### 4.3 Typed-in outputs: agent nodes only

The journal holds each kind's own result, and only an agent's result is the node's `{exit, message}`:

| Kind | Journaled result | Its message |
|---|---|---|
| agent | `{ value: { exit, message }, thread }` | its own |
| human | `{ choice, reason }` | the incoming message, after the reason |
| command | `{ code, output }` | built from code, output and the command |
| condition | the exit | the incoming message |
| join, subflow | derived | derived |

So `--output` and `from.outputs` take agent nodes only. `<node>=<file|->` replaces the message of that node's last copied visit (stdin with `-`, at most one `-`), and `:<exit>` also replaces its exit, checked against the node's exits in the current flow. Any other kind is refused with its kind named; to change what a Human, command or condition step decided, start at an earlier step (or at that step) instead. An edit moves the cut back (section 3, Approvals after an edit).

### 4.4 Run folder and run view

- `start.json` records `from: { runId, step, outputs?, treeAsIs?, inputs? }` (`step` resolved, never empty; `inputs` only the overridden ids). It is already mode 0600.
- The start writes `log.jsonl` itself: `run_started`, then one `step_seeded` event per copied step, `{ event: "step_seeded", step, kind, set: { status: "completed", result, startedAt, endedAt, seeded: { runId, step } } }`. The fold (`apply` in `host.ts`) gets its own branch for it, which creates the step: today an event with `set` and an unknown step assigns `set` to the run (`host.ts:98`). An edited step has `seeded: { runId, step, edited: true }`. Since `run_started` is there, the runner takes the resume path, so the log goes on with `run_resumed`.
- `RunStep` gains `seeded?: { runId: string; step: string; edited?: true }`.
- `<data>/runs/rewinds.json` maps each new run to its source (`{ "<runId>": "<sourceRunId>" }`, as `retries.json` does), so the source's page can list the runs started from it.
- `GET /api/runs/<id>` carries `from` (`null` when there is none) and `rewinds` (the run ids started from this run, `[]` when none).
- The run canvas shows copied steps as **From run** badges, dimmed, linking to the source step; the summary says "Started at `<step>` from run `<source>`", plus any `step_ran_before_cut` note.

### 4.5 Start dialog

**First cut:** a **Run again from here** button on the page of a stopped, cancelled or paused runner or sim run (next to Run again) opens the Start dialog with `from` set and no step: what replays, what runs (the step the run stopped at, and on), the worktree, the steps that start a fresh session, and, for a paused run, that it will be cancelled.

**Later cut:** a **Start from here** action on any completed step of an ended or paused run's canvas opens the Start dialog with the source's inputs prefilled. It lists what replays (steps, with their exits and Human answers), what runs, the worktree the run will use with the steps that already changed it, and each step that will start a fresh session instead of continuing a copied one. Each replayed agent step has an **Edit output** field.

No flow-file field: the flow format doesn't change.

## 5. Tickets

**First cut** (decision 2):

1. **Run again from where it stopped** (runner and sim, top-level runs, the default cut only): copy the source's completed steps, `step_seeded` and its fold branch, `RunStep.seeded`, thread and usage stripped, the payload carried, `start.json` `from`, the checks before the start, the paused source cancelled as part of the start, the worktree reused with its guards, `start --from` and `sim --from`, and the sim backend's agent counter primed from the copy (`src/sim/run.ts`). Child runs: a subflow step still running when the source stopped is invoked again, and its child replays its own completed steps. Opens the run-folder door (`host.ts`, `runner.ts`, `model/run.ts`).
2. **Readers**: `producedIn`, facts, report, usage and `sim save` as section 3 says; `step_ran_before_cut`. Blocked by 1.
3. **Run again from here**: `from` on the run route, `from` and `rewinds` in `GET /api/runs/<id>`, `rewinds.json`, the button and its Start dialog, the From run badges and the summary line. Before and after screenshots. Blocked by 1.
4. **Docs**: SPEC 6 and 8, and "Test a late step" in `docs/guide/running.md`. Each ticket updates SPEC for its own part; this one is the guide.

**Later, if people ask** (decision 2):

5. **Start at an earlier step**: `--at`, the `::` grammar for child steps, the cut across every child journal, `--tree-as-is` and its dialog checkbox (decision 4), and **Start from here** on a step.
6. **Typed-in outputs**: `--output` and `from.outputs`, agent nodes only, `edited`, every step after an edited one rerun (decision 5). Blocked by 5.
7. **Spike: T3 runs as a source**: read a real `t3 workflow show` with retries and a subflow, and say whether the copy can be translated.

## 6. Decisions and open questions

### Decided

Decided by Adam on 2026-12-16, in chat with the chief of staff, answering the zoomed-out overview of this design (recorded on #387: https://github.com/adamTrz/agentflows/issues/387#issuecomment-7770436668).

Agreed by Adam on 2026-12-16: "agree" (decision 1).

1. **Journal replay.** Copy the old run's steps, rather than typing earlier outputs into the start (Option A).

Agreed by Adam on 2026-12-16: "agree" (decision 2).

2. **The smallest cut first.** "Rerun from where it stopped, with my edits": `--from` alone, plus a **Run again from here** button. `--at` and edited outputs come later, if people ask.

Agreed by Adam on 2026-12-16: "agree with recommendations" (decisions 3, 4 and 5).

3. **A paused source is cancelled as part of the new start.**
4. **Starting from an earlier step is allowed** when the worktree already holds later changes, once the person has seen the list of later steps and accepted the tree as it is (later cut).
5. **Editing a step's output reruns every step after it**, approvals included (later cut).

Agreed by Adam on 2026-12-16: "I agree with your design details recommendation as well" (decisions 6 and 7; in chat with the chief of staff, recorded on #387: https://github.com/adamTrz/agentflows/issues/387#issuecomment-7770874489).

6. **A later `continueThreadOf` a copied step gets a new session**, and the Start dialog names each step this affects. Continuing would extend a session that belongs to the other run, and two tries from one source would share it.
7. **The source can be a run of an earlier version of the same flow.** Steps are matched by name; the start refuses a copied step whose node changed kind or lost the exit it took, and names it.

### Open for the later cut

Only `--output` (ticket 6) needs these; the first cut doesn't.

1. **Typed-in outputs only for agent steps?** Recommended: yes. Only an agent's journaled result is the node's own `{exit, message}`; to change what a Human, command or condition step decided, start at it or before it.
2. **Typed-in outputs with no past run: through a sim run first, or a seed field too?** Recommended: through a sim run first, and add a seed only if users ask after trying it.
