# Start a run from a given step: design

Issue: #387. Adam asked for this design on 2026-12-16. Status: proposal, nothing built.

Sources: this repo at `main` (`7621e09`): `src/runtime/interpreter.ts`, `src/runner/host.ts`, `src/runner/runner.ts`, `src/runs/start-run.ts`, SPEC sections 3.3, 5, 6, 7.3, 8 and 9, and `docs/retry-and-cleanup.md` (Retry build).

## 1. Problem

A user built a large flow with many subflows over two days. To test a late step, they had to rerun every step before it: every agent turn, every command, every Human answer. That costs time and tokens, and a late step gets tried only a few times a day.

What they want: start a run at a chosen step. The steps before it are not run again. Their outputs come from a past run, or are typed in, so `{{nodes.<id>.message}}`, `{{nodes.<id>.exit}}` and the incoming `{{message}}` still resolve at the chosen step and after it.

### What already exists

- **Replay by step name.** Both engines journal each step's result under its name, and a replay returns the journaled result instead of running the step again (`journaled` in `src/runner/host.ts`; T3 does the same in its own database). Step names are a pure function of the graph and the journaled results (SPEC 3.3), so a resume walks the same path. The walker keeps no state of its own: `ctx.nodes`, `ctx.threads`, visit counts and condition arrivals are all rebuilt by walking the journal.
- **Retry build** (`docs/retry-and-cleanup.md`) starts implement-chain at Build by passing `message` (the approved plan) and `worktree` (the folder the failed attempt left) as payload. That is a hand-made version of "start from a step" for one flow: it works because implement-chain branches on whether `message` is empty.
- **The simulator** answers agent steps from a sim file at no cost, and `sim save` turns a finished run into one. So a run that reaches a late step can already be made without tokens; what's missing is starting there.

### What is hard about it

- **State outside messages.** Earlier steps change files: the worktree, commits, a branch. A late step usually needs those files, not only the earlier messages. Seeding messages without the worktree tests the step against the wrong tree.
- **Where the step sits.** A step can be inside a parallel branch (`review@1`), in a loop (`build#3`), or inside a subflow. Its name, the joins after it and the condition counts around it all depend on how the walk got there.
- **Agent sessions.** A step with `continueThreadOf` continues an earlier step's session. If that earlier step is not run, there is no session of this run to continue.
- **Engines.** The built-in runner owns its journal (files in the run folder). T3 owns its journal in its own database, and Flows can't write to it.

## 2. Options

### Option A: rewind a past run (journal replay)

The new run starts with a copy of a past run's journal, cut at the moment the chosen step started. The walker runs the current flow from the top as on any resume: every step the copy holds replays from the journal, and the first step it doesn't hold runs for real. That is the chosen step, unless the flow changed earlier in the graph.

- **The cut.** "Start at step X of run R" keeps every step of R that completed before X's `step_started`. In-flight siblings in other parallel branches, X itself and everything after are left out, so they run.
- **The default cut** is "everything R completed". That covers the common loop: a run failed or paused at step X, the person fixes X's prompt, and starts again from where it stopped.
- **Subflows.** A child run's folder is `<runId>.<step>` (`invoke` in `host.ts`), so the same cut applies to the child's journal under the new run id. If X is inside a child, the parent's subflow step was still running at the cut, so it is not copied: the parent replays up to the subflow node, invokes the child, and the child replays up to X.
- **Typed-in outputs** are edits over the copy: `--output <node>=<file>` replaces the message (and optionally the exit) of that node's last copied visit. With no past run at all, the person gets one for free first: write the answers into a sim file, `agentflows sim`, then rewind from that sim run.
- **Worktree.** The `worktree` step is journaled, so the copy replays its path, and the new run works in the folder the past run left, with its files and commits.

| | |
|---|---|
| Runner and simulator | Works. A change in the host and the start, no change in the interpreter. Exact for parallel branches, loops, visit counts, condition arrivals and subflows, since the walk is the real one. |
| T3 | Not possible: T3's journal is in its database and Flows can't seed it. A T3 run can still be the **source** (its steps read through `t3 workflow show` have the same shape as `run.json`), but the new run runs on the runner. |
| Typed in | Only as edits over a past run, or through a sim run first. |
| Flow edited since the source run | Fine where steps keep their names. A copied step whose node now has other exits stops the run when replayed (`chose unknown exit`); the start checks this first and refuses with the step named. A copied step whose node is gone is never reached and is ignored. |
| Risk | Side effects are inherited, not repeated: commands before the cut don't run again, Human answers before the cut stand. That is the point, and the start dialog lists what will replay. |

### Option B: seeded node outputs (payload)

The run's payload gets a reserved key, `seed: { at, message, nodes }`. The interpreter fills `ctx.nodes` from `seed.nodes` and starts the walk at node `seed.at` with `seed.message` as its incoming message, instead of at `flow.start`. "From a past run" becomes a way to fill the seed: each node's latest output before the chosen step. `worktree` goes in the payload as Retry build already does.

| | |
|---|---|
| Runner and simulator | Works, through an interpreter change. |
| T3 | Works: the payload goes through `t3 workflow start`. But the payload schema of every compiled workflow gains `seed`, so every installed flow's hash changes and `install` raises every version, retiring open T3 runs of each flow it reinstalls (SPEC 9). |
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

**Option A, on the runner and the simulator.** It reuses the replay both engines already depend on, so it is exact where B is lossy: parallel branches, loops, joins, condition counts and subflows all come out as in the source run, under the same step names. The interpreter, the compiled file and T3 versions don't change. The worktree comes along for free.

T3 runs can be a source but not a target. A start from a step with `mode: "t3"` is refused with the reason ("T3 keeps its own journal; this start runs on the Flows runner"). T3 is optional (ADR-0001), and this is a tool for building flows, which happens on the runner and the simulator.

Typed-in outputs are edits over a source run (`--output`). A person with no source run makes one with the simulator. If that turns out too roundabout in use, B can come later for that case alone, since the two don't conflict: B's seed would build a synthetic journal and go through the same path.

### Decisions inside A

- **Sessions: fresh.** Copied agent results lose their `thread`, so a later `continueThreadOf` opens a new session instead of continuing the source run's session (which would load and extend a session that belongs to another run). See question 3.
- **Worktree: reuse in place, guarded.** The start refuses when the source's worktree folder is gone (the sweep removes idle clean ones after 7 days), or when an open run works in it. See question 2.
- **Usage.** Copied steps carry no usage, so the usage history doesn't count them twice.
- **Source runs.** Any ended or paused runner, sim or T3 run of the same flow id. A running or waiting source is refused: its journal is still moving, and two runs would work in one worktree.
- **The cut by name.** `--at` takes a step name of the source run (`build#2`, `review@1`, `impl/review` for a step inside the `impl` subflow's child run). A node id alone means its first visit.

## 4. Public shapes

These are the one-way doors: once a flow user or an agent builds on them, they stay.

### CLI

```
agentflows start <flow> --from <run> [--at <step>] [--output <node>=<file|->[:<exit>] ...] [other start flags]
agentflows sim   <flow> --from <run> [--at <step>] [--output ...]
```

- `--from <run>`: the source run id. Its flow id must be `<flow>`.
- `--at <step>`: the step of the source run to start at. Default: after everything the source completed.
- `--output <node>=<file|->`: replaces that node's last copied message with the file's text (stdin with `-`, at most one `-`). `:<exit>` also replaces its exit, checked against the node's exits in the current flow. An `--output` for a node with no copied step is refused.
- `--detach` and `--brief` work as today. `--brief` with `--from` is refused, since the brief is the first step's incoming message, which the copy already replays.

### Run route

`POST /api/flows/<id>/runs` takes an optional:

```json
"from": {
  "runId": "run-implement-chain-20261216-101500",
  "step": "review#2",
  "outputs": { "plan": { "message": "…", "exit": "approved" } }
}
```

`step` and `outputs` are optional. Refused with a 400: an unknown or open source run, another flow's run, an unknown step, `mode: "t3"`, a gone or busy worktree, a copied step whose exit the current flow no longer has, an `outputs` entry for a node with no copied step or with an unknown exit, and `from` with `brief`.

### Run folder and run view

- `start.json` records `from: { runId, step, outputs? }` (`step` resolved, never empty). Outputs are kept here as given, since `start.json` is already mode 0600.
- `log.jsonl` starts with `run_started`, then one `step_seeded` event per copied step: `{ event: "step_seeded", step, kind, set: { status: "completed", result, seeded: { runId, step } } }`. A step overridden by `--output` gets `seeded: { runId, step, edited: true }`.
- `RunStep` gains `seeded?: { runId: string; step: string; edited?: true }`.
- `GET /api/runs/<id>` carries `from` (`null` when there is none), like `brief` and `origin`.
- The run canvas shows copied steps as **From run** badges, dimmed, linking to the source step; the summary says "Started at `<step>` from run `<source>`". The source run's page lists the runs started from it.
- A copied step's child run folder is `<newRunId>.<step>`, holding only its seeded log.

### Start dialog

A **Start from here** action on any completed step of a past run's canvas opens the Start dialog with the flow's current inputs, the source run's inputs prefilled, and a list: what replays (steps, with their exits and Human answers), what runs, and the worktree the run will use. Each replayed agent step has an **Edit output** field.

No flow-file field: the flow format doesn't change.

## 5. Tickets

1. **Seed a run from a past run's journal** (runner and sim, top-level only): the cut, `step_seeded`, `RunStep.seeded`, thread and usage stripped, `start.json` `from`, the start checks (source state, flow id, exits, worktree), `start --from --at` and `sim --from --at`. Opens the run-folder door (`host.ts`, `runner.ts`, `model/run.ts`).
2. **Start inside a subflow**: cut child journals under the new run id; `--at <subflow>/<step>`. Blocked by 1.
3. **Typed-in outputs**: `--output` and `from.outputs`, `edited`. Blocked by 1.
4. **Run route and run view**: `from` on the route and in `GET /api/runs/<id>`, the From run badges, the summary line, and the source run's list. Blocked by 1.
5. **Start from here in the UI**: the canvas action and the dialog's replay list and Edit output fields. Blocked by 3 and 4. Before and after screenshots.
6. **T3 runs as a source**: read the cut from `t3 workflow show`. Blocked by 1.
7. **Docs**: SPEC 6 and 8, `docs/guide/running.md`, and a guide section "Test a late step" (sim run, then rewind). Each ticket updates SPEC for its own part; this one is the guide.

## 6. Open questions for Adam

1. **Journal replay (A) or seeded outputs (B)?** Recommended: A, on the runner and the simulator, with T3 runs allowed as a source but not as the engine. B changes the payload of every compiled flow, which bumps every T3 version, and loses the step's place in parallel branches, loops and subflows.
2. **Worktree: reuse the source's folder in place, or copy it?** Recommended: reuse in place, refused when the folder is gone or an open run uses it. A copy (a new worktree from the source's branch plus its uncommitted changes) keeps the source's tree as it was, but adds a git step that can fail on its own and costs 3 to 6 GB per try with node_modules. The cost of reusing: a second try from the same source works in the tree the first try changed, so the person resets it with git, or starts the second try from the first try's run instead.
3. **A later `continueThreadOf` a copied step: new session, or continue the source run's session?** Recommended: new session. Continuing would extend a session that belongs to the other run, and two tries from one source would share it.
4. **Typed-in outputs with no past run: through a sim run first, or a seed field too (B for that case)?** Recommended: through a sim run first, for now, and add a seed only if users ask after trying it. It keeps one mechanism.
5. **Human answers before the cut replay. Should the Start dialog ask the person to re-confirm approval steps (for example a plan approval) instead?** Recommended: no re-ask, but the dialog lists each replayed answer with its step, so the person sees what stands. Starting the run is the person's action, on their own past run.
6. **Can the source be a run of an older version of the flow?** Recommended: yes, any run of the same flow id. Steps are matched by name; the start refuses only on an exit the current flow no longer has, and names that step.
