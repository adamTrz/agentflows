# Browser checklist: spec section 6 without T3

One line per row of `docs/v2-agent-agnostic.md` section 6, plus the step 9b items. Each result is passed, failed or skipped, never inferred.

## 2026-12-04, step 9b (#40)

Setup: `serve --root .sandbox/home` on Node 26 with no `AGENTFLOWS_T3_CLI`. `agents.json` had `fake` (alias `fakeInstance`) and `claude`, both on the fake ACP agent (`test/fixtures/fake-acp/agent.ts`), so no real agent ran. Three one-step flows: one submits a PR line with a cost, one reports no cost, one waits for cancel. Then a second pass with `AGENTFLOWS_T3_CLI` set to `test/fake-t3.ts`.

| Row | Result | Seen |
| --- | --- | --- |
| Token usage | passed | Step inspector: "tokens 10 in / 120 out · cost $0.012". Usage page: runner runs listed with tokens. |
| Linked PRs | passed | Run inspector: "PRs found in step output", "Pull request #7". |
| Cancel | passed | Cancel run with a reason on a runner run: the run showed `cancelled` with the reason, and a Queued step of another run took the freed slot. |
| Install in T3 | passed | No T3 CLI: no Install in T3 button, top bar says "T3 not found: runs use the Flows runner", Start dialog has no T3 option and starts on the runner. With the fake T3 CLI: the button is back and the dialog defaults to T3. |
| Run listing | passed | Each run tagged: "runner · fake", "runner · claude", "simulated", "T3". |
| Run inputs for "About" | passed | The run title came from its input ("Fake PR: canvas"). |
| Open an agent's thread | passed | "Transcript (Flows)" on the agent step: prompt, agent reply, tool call, submit. On the `claude` agent: `claude --resume <session>` and Copy (button showed "Copied"). |
| Answer from T3's Workflows page or phone | skipped | Not offered without T3, by design. |
| Project registration | passed | Runner runs started with no `t3 project add`. |
| Stuck detection | skipped | No run was left to time out in the browser; the runner tests cover the timeout. A timed-out step shows its error "timed out after ...". |
| Worktrees | skipped | The checked flows use no `workspace`; continued threads and worktrees are #26. |
| Notifications, report window, outputs | skipped | Not looked at in this pass; the Human question dialog opened and was answered from the canvas. |
| Queued (9b) | passed | The fourth agent step with three slots taken: node "Queued", inspector timeline "queued". |
| Cost n/a (9b) | passed | Agent that reports no cost: step "cost n/a", Usage "n/a"; the Claude-like run shows "$0.012". |
| Engine switch (9b) | passed | Start dialog: runner with an agent picker; Run again on a runner run opens with the runner and its agent preselected. |
| Models the run used (9b, decision 6) | passed | Run inspector: "fakeInstance/m2 on fake (m2)". Which entries are substitutions shows once #38 lands. |
| T3 runs as before | passed | With the fake T3 CLI: a T3 run shows "T3 workflow run", Cancel run and its question, as before; its list row gains the "T3" tag. |
