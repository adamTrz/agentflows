# Retry build and worktree cleanup

How agentflows restarts a failed Implement chain, and how it cleans up the worktrees runs leave behind. This page describes the code as built. Git history keeps the earlier design.

## Retry build

When the Implement chain inside a larger run, such as ticket-to-fix or investigate-and-decide, has failed or been cancelled, **Retry build** starts it again with the approved plan. A chain that is still running or paused gets no button until it ends. It skips triage and plan approval, and it works in the worktree the failed attempt left when that folder still exists.

### When the button shows

`retryOf` in `src/runs/open-runs.ts` decides it. A run's page shows **Retry build** when all of these hold:

- The run is a root run, not a subflow run, and it has ended.
- Its flow has a subflow step that runs `implement-chain`, and the run has a child run from that step. The newest such child is the one retried.
- That child run has ended, and it didn't end at "Approved to ship" (`ship-approved`).
- `implement-chain` is in the flow library the page has loaded.

### What it starts

The button opens the start dialog for `implement-chain`, filled with the child run's own input. That input holds the approved plan as `message`, plus the project, ticket, verify command and base. The dialog adds `worktree` when the child's worktree still exists: the `worktree` from the child's input, or else the one its "worktree" step made (`runWorktree` in `src/server/cleanup.ts`). When that folder is gone, the dialog leaves `worktree` out and the run makes a fresh one. The dialog says which of the two will happen.

The new run is a root `implement-chain` run:

- Its first node, "Plan given?" (`has-plan`), sees the plan in `message` and goes straight to Build.
- With `worktree` in its input, the run makes no worktree of its own, and its agents and commands work in the given one. A run started on its own accepts `message` and `worktree` in its input (the input schema at the end of `src/runtime/interpreter.ts`).

### Links between the runs

The start request carries `retryOf`, the parent's run id. `noteRetry` in `src/runs/open-runs.ts` stores it in `<data>/runs/retries.json`, a map from the new run's id to the parent's. The new run's page shows **Retry of an earlier run**, which opens the parent. The parent's page shows **Retry 1**, **Retry 2** and so on, one per retry.

The retry has its own outcome. The parent stays ended, and nothing the retry does changes it.

## Worktree cleanup

Flow worktrees live in one folder: `AGENTFLOWS_WORKTREES`, or `~/.agentflows/worktrees` when it is unset (`worktreesRoot` in `src/home.ts`). The `--root` data folder doesn't move it. Two kinds of worktree go there:

- The flow's own worktree, made by the "worktree" step (the shell command near the end of `src/runtime/interpreter.ts`), on a `flows/<folder name>` branch.
- A runner agent step's worktree, when the step asks for one (`newWorktree` in `src/runner/host.ts`), named the same way.

Nothing else writes to that folder, so cleanup looks only there. It never touches worktrees outside it, such as `~/.t3/worktrees` or a worktree passed in as `worktree`.

### At run end

The server watches each open run and its subflow runs (`watchRun` in `src/server/server.ts`). Watchers live in memory: on start, and every 30 seconds after (`REWATCH_MS`), the server watches the open runs again, so a run that ended while the server was down is never watched, and its servers aren't stopped. When a run the server watches ends, in any end state, the server reads its flow worktree from the "worktree" step and calls `stopServersIn` on it. `stopServersIn` lists the processes that listen on a TCP port, keeps those whose working folder is the worktree or inside it, and sends each one `SIGTERM`. That stops Metro and other dev servers an agent left running. It never stops a process by port alone or one outside the worktree.

The worktree itself stays, so Retry build can reuse it.

### The daily sweep

The server runs `sweepKeepingOpenRuns` 10 seconds after it starts, then once a day (`SWEEP_EVERY_MS`). It logs each worktree it removed or trimmed.

It first collects the worktrees open runs work in, and keeps them whatever their idle time:

- Runner runs: `openRunFolders` reads each run's `run.json`. For a run that hasn't ended, it keeps the flow worktree and each agent step's working folder.
- T3 runs, when a T3 CLI is configured: `openT3RunFolders` in `src/runs/t3-runs.ts` lists T3's open `flow-` runs and keeps the worktree each one made, or was given in its `worktree` input. When T3's runs can't be read, the sweep keeps every worktree that day and logs why.

Then `sweepWorktrees` looks at each other worktree in the folder. "Idle for N days" means no file outside `node_modules` and `.git` changed in that time.

| Worktree | Idle for | What happens |
| --- | --- | --- |
| Clean (`git status --porcelain` is empty) | 7 days | Removed with `git worktree remove`, then `git worktree prune`. Its `flows/*` branch is deleted when no other branch or remote holds its commits. |
| With uncommitted work | 14 days | Only `node_modules` is deleted. The source and the changes stay. |
| Either kind | less than that | Kept |

Before it decides, the sweep deletes an idle worktree's untracked top-level `.env` and `.env.*` files: copies of the project's secrets (#133). A tracked file such as `.env.example` stays. A worktree whose only change was such a copy then counts as clean, and that sweep removes it. The idle window is chosen before the copies go, though: a copy git doesn't ignore makes the worktree count as having uncommitted work, so it waits the 14 days, not 7. A worktree that an open run works in, or that was used within its days, keeps them.

A worktree with uncommitted work is never removed, and the sweep saves no patch. It never uses `--force` on a worktree.

### Copying `.env`

The "worktree" step, and a runner agent step's worktree, copy `.env` and `.env.local` from the project's checkout only when the project's `.agentflows/project.json` sets `"copyEnv": true` (#133). A repo whose install needs a token from `.env` has to set it, or Build in a flow worktree fails and Retry build has nothing to retry.

### Simulator leases

The server doesn't release simulator leases: nothing in `src/` calls simlock. The device step in `flows/verify-ticket.flow.json` tells the agent to lease with `simlock lease ... --ttl 2h`, to release the lease when done, and to boot no simulator or emulator outside simlock. A lease the agent forgets expires after 2 hours.

### What a run can leave behind

| Resource | Cleaned by |
| --- | --- |
| Flow worktree and its `flows/*` branch | The daily sweep |
| `node_modules` and build output | The sweep, with the worktree, or alone after 14 idle days with uncommitted work |
| Metro and other dev servers started in the flow worktree | `stopServersIn` at run end |
| Simulator leases | The agent's release, or the 2-hour lease expiry |
| Logs in `<data>/runs/` | Kept on purpose |
