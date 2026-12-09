# Retry build and run cleanup: spec

Status: built, not yet tried on a live T3 run. Where the build differs from the design below:

- Simulator leases: simlock forbids agents from setting their own agent id under Claude Code, so the server cannot tell which leases a run holds and releases none. Agents lease with `--ttl 2h` and release when done; a forgotten lease expires.
- Retention goes by worktree state, not by run outcome: idle 7 days and clean removes the worktree (and its `flows/*` branch when it has no commit of its own); idle 14 days with uncommitted work deletes node_modules only. "Idle" means no file outside node_modules and .git changed in that time. A worktree with uncommitted work is never removed, so no patch is saved.
- Untracked top-level `.env` / `.env.*` copies are the one exception: an idle worktree loses them before the sweep decides, so a worktree whose only change was such a copy counts as clean (#133).
- A worktree an open run works in is skipped whatever its idle time, `.env` copies included: a runner run's (from its `run.json`) and a T3 run's, subflow runs included (its "worktree" step, or the `worktree` its input names) (#262). When a T3 CLI is configured but T3's runs can't be listed, or an open one can't be shown or its input read, the sweep keeps every worktree that day.
- No ownership record: the sweep only looks inside the flows' own worktrees folder (`AGENTFLOWS_WORKTREES`, default `~/.agentflows/worktrees`), which nothing else writes to.
- Not built: the worktree size and the "Delete now" button on the run page.
- `.env` and `.env.local` are copied from the checkout only when `project.json` sets `"copyEnv": true` (#133); `.wayfinder` is not linked.

## Part 1: Retry build

### Goal

When the Implement chain inside a ticket-to-fix (or investigate-and-decide) run fails, gets stuck or is abandoned, start it again without redoing triage and plan approval, in the worktree the failed attempt left behind.

### What exists today

- implement-chain skips planning when it gets a non-empty `message` (`has-plan`).
- A run started on its own already accepts `message` and `worktree` in its input (`src/runtime/interpreter.ts:253`), and `POST /api/flows/:id/runs` passes any input keys through (`src/server/server.ts:423`).
- With `worktree` given, the flow makes no worktree and its agents and commands work in the given one (`interpreter.ts:100`, `:128`, `:210`).
- The child run's own input (`workflow_runs.input_json`) holds the approved plan as `message`, plus project, ticket, verify and base. Its "worktree" step result holds the worktree path.

### Behavior

1. A parent run page shows **Retry build** when the parent is not running or waiting, it has an Implement chain child, and that child did not end at "Approved to ship" (or the child failed or was cancelled).
2. Clicking it opens the start dialog for implement-chain, filled with the child's input, plus `worktree` set to the child's worktree when that folder still exists. Missing folder: no `worktree`, so the run makes a fresh one. The dialog says which of the two will happen.
3. Start launches a root implement-chain run. It starts at Build with the plan; no triage, no plan approval.
4. The new run's page links back to the parent ("Retry of <parent run>"), and the parent's page lists its retries.

### Changes

- `server.ts`: `runInputs()` also returns child runs' input (today root runs only). `getDetail` adds `retry: { input, worktree, worktreeExists }` to a parent detail when rule 1 holds, reading the worktree from the child's "worktree" step result.
- `server.ts`: `POST /api/flows/:id/runs` accepts `retryOf`, stored in `<data>/runs/retries.json` (runId to parent runId), so both pages can link.
- `App.tsx`: the Retry build button next to Run again, using the same `RunDialog` with `prefill`.
- Sims: the same, from the sim run's child record.
- Test: a sim ticket-to-fix run whose build fails, then a retry that starts at "build", reuses the worktree path and creates no new worktree.

### Not in scope

Retrying any step other than Implement chain, retrying inside a running parent, and carrying the retry's result back into the parent run (the parent stays ended; the retry has its own outcome).

## Part 2: Run cleanup

### What a run can leave behind

| Resource | Source | Cleaned today |
| --- | --- | --- |
| Worktree and `flows/*` branch | `interpreter.ts:210-224` | no |
| node_modules and build output, about 3 to 6 GB per worktree | Build installs dependencies | no |
| Metro or other dev servers | agents start them on their own | no |
| Simulator leases | `simlock` in the verify-ticket device step | only if the agent releases |
| Android emulators | agents boot them outside simlock | no |
| Logs in `<data>/runs/` | server | kept on purpose, small |

Nothing has piled up yet: `~/.agentflows/worktrees` does not exist and no `flows/*` branches exist.

### Design

A server job, not a flow step: a step cannot run after a run fails, gets stuck or is cancelled, while the server's `watchRun` (`server.ts:254-287`) sees every end.

1. **Ownership record.** When the worktree step makes a worktree, record runId, path, branch, base and start time in `.runs/owned/<runId>.json`. Agents get `AGENTFLOWS_RUN=<runId>`, and the prompts tell them to lease simulators with `simlock lease --agent-id $AGENTFLOWS_RUN --ttl 2h`.
2. **At run end (any end state):**
   - Release simlock leases tagged with this runId, then `xcrun simctl shutdown <udid>`.
   - Stop processes listening on a port whose working directory is inside the run's worktree.
   - Keep the worktree.
3. **Sweep, daily and at server start**, over owned worktrees only:
   - Failed, stuck, cancelled or abandoned: after 14 days, delete node_modules only. Source and diff stay for Retry build, which reinstalls.
   - Approved to ship: remove once its branch is merged or gone, or after 7 days if `git status --porcelain` is empty.
   - Rejected: save `git diff HEAD` to `.runs/<runId>.patch`, then remove after 7 days if clean. With uncommitted work it stays and is shown in the UI.
   - Then `git worktree prune`, and delete the local `flows/*` branch only when it has no commits that exist nowhere else.
4. **UI.** The run page shows the worktree, its size, and "kept for retry, cleaned on <date>", with a **Delete now** button that asks before deleting uncommitted work.

### Never

- Delete a worktree with uncommitted or untracked changes without a click, other than the untracked top-level `.env` / `.env.*` copies, which the sweep deletes from an idle worktree before it decides (#133).
- Touch worktrees the run did not make: `~/.t3/worktrees`, `mi-worktrees` siblings, or one passed in as `worktree`.
- Kill a process outside the run's worktree, or kill by port alone.
- Release a lease not tagged with the runId; no global `simlock cleanup` or `simlock nuke`.
- Use `--force` or `git branch -D` on unmerged work.

### Related bug

Fixed: the worktree step copies `.env` and `.env.local` (`src/runtime/interpreter.ts`), since #133 only when the project's `.agentflows/project.json` sets `"copyEnv": true`. A repo like this one, whose install needs a token from `.env`, has to set it, or Build in a flow worktree fails again and Retry build has nothing to retry. Before that, the interpreter's `git worktree add` did not copy `.env`, which `mi-worktrees add` does, so `bun install` got a 401 from the private registry and Build in a flow worktree failed on the mobile repo. Retry build depends on Build working at all.

## Open questions (defaults unconfirmed)

1. Retention before node_modules goes for failed or abandoned runs: 14 days.
2. Approved to ship: remove the worktree when its branch is merged or gone: yes.
3. Rejected: keep a patch in `.runs/` before removal: yes.
4. Can `simlock release` filter by agent id? Not checked. Fallback: record the lease ids the agent prints.
5. Emulators booted outside simlock: forbid it in prompts rather than clean it up.
6. Order: `.env` fix first, then Retry build, then cleanup.

Implement it?
