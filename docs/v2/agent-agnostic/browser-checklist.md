# Browser checklist: spec section 6 without T3

One line per row of `docs/v2-agent-agnostic.md` section 6, plus the step 9b items. Each result is passed, failed or skipped, never inferred.

## 2026-12-04, step 9b (#40)

Setup: `serve --root .sandbox/home` on Node 26 with no `AGENTFLOWS_T3_CLI`. `agents.json` had `fake` (alias `fakeInstance`) and `claude`, both on the fake ACP agent (`test/fixtures/fake-acp/agent.ts`), so no real agent ran. Three one-step flows: one submits a PR line with a cost, one reports no cost, one waits for cancel. Then a pass with `AGENTFLOWS_T3_CLI` set to `test/fake-t3.ts`. A second pass after the review of PR #66 added a flow whose agent step times out after 5 seconds and used the shipped `implement-chain`.

| Row | Result | Seen |
| --- | --- | --- |
| Token usage | passed | Step inspector: "tokens 10 in / 120 out · cost $0.012". Usage page (second pass): runner runs with tokens, and context "2k of 200k" from the agent's last `usage_update`. A step whose agent sends no `usage_update` shows context "not reported". |
| Linked PRs | passed | Run inspector: "PRs found in step output", "Pull request #7". |
| Cancel | passed | Cancel run with a reason on a runner run: the run showed `cancelled` with the reason, and a Queued step of another run took the freed slot. |
| Install in T3 | passed | No T3 CLI: no Install in T3 button, top bar says "T3 not found: runs use the Flows runner", Start dialog has no T3 option and starts on the runner. With the fake T3 CLI: the button is back and the dialog defaults to T3. |
| Run listing | passed | Each run tagged: "runner · fake", "runner · claude", "simulated", "T3". |
| Run inputs for "About" | passed | The run title came from its input ("Fake PR: canvas"). |
| Open an agent's thread | passed | "Transcript (Flows)" on the agent step: prompt, agent reply, tool call, submit. On the `claude` agent: `claude --resume <session>` and Copy (button showed "Copied"). |
| Answer from T3's Workflows page or phone | skipped | Not offered without T3, by design. |
| Project registration | passed | Runner runs started with no `t3 project add`. |
| Stuck detection | passed | Second pass: an agent step with `timeout: "5 seconds"` on the fake's hang scenario failed and its inspector said "Timed out after 5 seconds." The 30-minute "looks stuck" notification now fires for T3 runs only (read in `watchRun`, not waited for). The run's own detail still shows the raw `Cause([Fail(Error: timed out after 5 seconds)])`. |
| Worktrees | skipped | The checked flows use no `workspace`; continued threads and worktrees are #26. |
| Report window, outputs | passed | Second pass: a runner run that ended at "Shipped" opened its report window on its own, and Produced listed the PR. |
| Notifications | skipped | They are macOS notifications from the server, not shown in the page; checking them needs a run watched on the desktop. The notify path is unchanged. |
| Queued (9b) | passed | The fourth agent step with three slots taken: node "Queued", inspector timeline "queued". |
| Cost n/a (9b) | passed | Agent that reports no cost: step "cost n/a", Usage "n/a"; the Claude-like run shows "$0.012". |
| Engine switch: Start (9b) | passed | Start dialog with no T3: runner preselected with an agent picker; started a run on the default and, in the second pass, on "Every step on fake" (the run records `agent: fake`). |
| Engine switch: Run again (9b) | passed | Run again on a runner run opens with the runner and its agent preselected. |
| Engine switch: Retry build and Implement this plan (9b) | skipped | Both start `implement-chain`, which the runner refuses until #26 (PR #65): its steps continue a session. |
| Shipped flow on the runner default | failed | Second pass: `implement-chain` Start on the default runner answers "step \"build\" continues the session of \"build\", which runs on real agents only once #26 lands". Expected until #65 lands; re-check then. |
| Models the run asked for (9b, decision 6) | passed | Run inspector: "fakeInstance/m2 on fake (m2)"; the model that answered is in each step's transcript. Which entries are substitutions shows once #38 lands. |
| T3 runs as before | passed | With the fake T3 CLI: a T3 run shows "T3 workflow run", Cancel run and its question, as before; its list row gains the "T3" tag. |
