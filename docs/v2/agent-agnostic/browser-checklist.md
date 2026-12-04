# Browser checklist: spec section 6 without T3

One line per row of `docs/v2-agent-agnostic.md` section 6, plus the step 9b items. Each result is passed, failed or skipped, never inferred.

## 2026-12-04, step 9b (#40)

Setup: `serve --root .sandbox/home` on Node 26 with no `AGENTFLOWS_T3_CLI`. `agents.json` had `fake` (alias `fakeInstance`) and `claude`, both on the fake ACP agent (`test/fixtures/fake-acp/agent.ts`), so no real agent ran. Three one-step flows: one submits a PR line with a cost, one reports no cost, one waits for cancel. Then a pass with `AGENTFLOWS_T3_CLI` set to `test/fake-t3.ts`. A second pass after the review of PR #66 added a flow whose agent step times out after 5 seconds. A third pass after merging #65 (#26) ran the shipped `implement-chain` and `investigate-and-decide` on `fake`, in a throwaway git repo, with the fake offering session resume.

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
| Engine switch: Implement this plan (9b) | passed | Third pass: an `investigate-and-decide` runner run on `fake` ended at "planned"; Implement this plan opened with the runner and `fake` preselected and started `implement-chain` on the runner. |
| Engine switch: Retry build (9b) | passed | Third pass: an `investigate-and-decide` runner run whose implement child was rejected showed Retry build; it opened with the runner and `fake` preselected and the earlier worktree, and the new run started at Build, recorded as a retry of that run. The parent had no ticket (only a problem), so the dialog's empty ticket field had to be filled; that is the same on every engine. |
| Shipped flow on the runner | passed | Third pass, after merging #65: `implement-chain` on `fake` ran plan, build, verify, the two-axis review subflow and the PR draft in its worktree and ended at "ship-approved"; `investigate-and-decide` continued the investigate session in write-up. The fake offered session resume for this. |
| Models the run asked for (9b, decision 6) | passed | Run inspector: "fakeInstance/m2 on fake (m2)"; the model that answered is in each step's transcript. Which entries are substitutions: see the step 8c row "Substitution on the run". |
| T3 runs as before | passed | With the fake T3 CLI: a T3 run shows "T3 workflow run", Cancel run and its question, as before; its list row gains the "T3" tag. |

## 2026-12-04, step 8c (#39)

Setup: `serve --root .sandbox/home` on Node 26 with no `AGENTFLOWS_T3_CLI`, and `HOME` set to a sandbox folder whose only skill is `.claude/skills/pr-body`, so no real skill folder was read. `agents.json` had `claude` on the fake ACP agent and `copilot` on a command that does not exist, so no real agent ran. Two one-step flows, `copilot-draft` and `copilot-other`, each with a "Draft PR text" step on `acpRegistry_github_copilot/gpt-6.1-terra` whose prompt names the pr-body skill.

| Row | Result | Seen |
| --- | --- | --- |
| Skill note (decision 9) | passed | Start dialog on the runner, each step on its own agent: "Step "Draft PR text" names the pr-body skill, which claude (~/.claude/skills) has but copilot does not ... The step still runs." Start stays enabled. |
| Skill note follows the agent | passed | "Every step on claude": the note is gone. |
| Substitution question | passed | Start on `copilot-draft` answered with the question: the model, its step, "Because copilot cannot run here: /nonexistent/copilot does not exist ...", an agent picker with claude preselected and copilot marked "not available here", and a model field. The button reads "Save and start". |
| Answer saved | passed | Save and start with claude and model `opus` wrote `{ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }` to `substitutions.json`. The first try showed the start check's error (the sandbox's fake agent pointed at an old Node), with the answer already saved; that was the sandbox, not the dialog. |
| Answer reused by another flow | passed | Start on `copilot-other` started at once with no question and ended at "Done". |
| Substitution on the run | passed | Models panel: "acpRegistry_github_copilot/gpt-6.1-terra on claude (opus) · substituted (substitutions.json)". Step inspector: "ran on claude (opus), substituted for acpRegistry_github_copilot/gpt-6.1-terra". |
| Model the agent does not offer | passed | Second pass, after the review of PR #69: an answer of claude with model `opuss` came back as the question again ("Because it maps to claude/opuss, but claude does not offer model opuss; it offers default, opus, m1 ..."), the picks kept, and `substitutions.json` was not written. |
| Saved answer that fails (second pass) | passed | `substitutions.json` hand-edited to `claude/opuss`: Start on `copilot-other` asked again, "Because <file> maps it to claude/opuss, but ...", with claude and `opuss` prefilled. Changing the model to `opus` started the run and replaced the entry. |
| Nothing picked (second pass) | passed | Agent set back to "Choose an agent": Save and start disabled, "Pick an agent for at least one model to start." The notes list shows the default cursor. |
| Engine switch while asked (second pass) | passed | Question shown, then Simulate picked: the question went away, the button read Start, a simulated run started and `substitutions.json` stayed `{}`. Run in T3 skipped: no T3 CLI in this pass. |
| Run again on a runner run (second pass) | passed | Run again on a runner run started with no named agent: the runner preselected, "Each step on the agent its model names", and with the store mapping the step it started without a question. |
| Session that fails to open | skipped | Covered by the server test (a command that exits with "login expired" is a plain 400 with no question); not clicked through. |
