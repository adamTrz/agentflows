# Run a flow

![A simulated two-axis-review run on the live canvas: the steps go from Working to Done, the exits taken turn green, and the run ends at Clean](assets/rec-05-run.gif)

([MP4](assets/rec-05-run.mp4))

## Start a run

Open a flow and click **Run…**:

![The Start dialog for Two-axis code review: the project /tmp/flows-demo/my-app, the inputs base and pr, and the choice between "Run on the Flows runner" and "Simulate (scripted agents, real commands)", with Simulate picked](assets/05-start-dialog.png)

- **Inputs:** the flow's inputs, with their defaults filled in. Required ones are starred. A required input left empty takes its default; one with no default stops the run before it starts. A subflow gets the inputs its caller has, by id, and fills in its own defaults for the required ones the caller lacks. To pass a value under another name, select the subflow block and fill in its **Inputs**: a template per input, such as `{{input.issue}}` for the subflow's `ticket`, which the file keeps as `"inputs": { "ticket": "{{input.issue}}" }`. A blank field leaves the input unmapped. A value that comes out empty fills in the subflow's default only for a required input; an optional one gets it empty. Map the value as it is, without `|sh`: a subflow command that quotes it with `|sh` would quote it twice. The `project` input comes from the project picked at the top of the page.
- **Run on the Flows runner:** real agents over ACP. By default each step runs on the agent its model names. "Every step on claude" puts the whole run on one agent. When a model has no agent here, the dialog asks what to run it on ([substitutions](readiness.md#a-model-you-dont-have-substitutions)). It also lists each agent step's runtime mode.
- **Simulate:** agents answer from `<flow>.sim.json`, commands run for real, and Human steps wait for you. It spends no tokens.

From a terminal it's the same thing:

```sh
agentflows sim two-axis-review --input project=$PWD                  # simulator
agentflows start two-axis-review --input project=$PWD                # Flows runner
agentflows start two-axis-review --input project=$PWD --agent claude --model sonnet
```

`two-axis-review` reviews your uncommitted changes by default. Pass `--input pr=<number or link>` to review a PR instead, or `--input base=<ref>` to review a branch against that ref.

`start` blocks until the run ends or pauses, and Ctrl-C cancels it. A run started from the terminal shows on the canvas of any `agentflows serve` that uses the same data folder.

To start and follow runs from the GitHub Copilot app's chat instead, install its extension: [The Copilot app canvas](copilot-app.md).

## Watch it live

The run canvas is read only and updates as the run goes. Each step gets a badge: Queued, Working, Needs you, Done (×N for a step visited more than once), or Problem. The exits taken turn bold, with green wires, and the rest are dimmed.

![A finished two-axis-review run: Read the change, both reviews, both claim checks, Merge findings and Verify against the codebase all Done, ending at Clean, with the taken wires green](assets/05-run-done.png)

Once the run ends, its [scorecard](#see-how-a-run-went-the-scorecard) opens at the top of the panel on the right.

Below the scorecard is a summary card: how the run stands (ended, needs you, running or stopped), its ending and final message, or the question waiting for you. Below it are the files and links the run produced, then History: hand-offs, the ending, each step and the start, newest first. Open an entry to see its output; a step that ran more than once lists each run, and each run opens on its own. **Expand all** and **Collapse all** open or close every entry. Click a step on the canvas to open its entry: only the panel scrolls, so the canvas stays where it is. An opened subflow step has **Open subflow run**.

## See how a run went: the scorecard

When a run ends, the top of its panel says how it went: how it ended, how long it took, and what went wrong on the way.

![The scorecard of a fix-and-test run that gave up: Ended at Gave up, with 3 loops, 3 correction prompts, 81.4k tokens. Details lists the time, the tokens, the loops Fix ×3, Test ×3 and Attempts ×3, a correction prompt on each Fix, and the model each Fix ran on](assets/11-scorecard-card.png)

- **The first line** is how the run ended: at an End step, failed in a step, or cancelled.
- **The summary** adds the time, loops, failed attempts, correction prompts, rejects and tokens. A clean run says "no loops, failures, rejects or correction prompts".
- **Details** lists each of them by step, plus permission questions, the time agents worked and the time spent waiting on a person, and the model each step asked for and ran on.

Each fact names its step. Click it to select that step on the canvas and open its entry in History. While the run is going, the panel says the scorecard appears when the run ends.

A run that paused on a failure shows its scorecard too, so you see where it stopped and why before you resume it:

![The scorecard of a paused run: Failed in Fix (paused): Internal error, with 1 failed attempt, and the failed attempt and model listed under Details](assets/11-scorecard-failed.png)

On a T3 run, correction prompts, queue time, tokens, models and permissions answered without a person aren't recorded, and the scorecard says so once.

### From a terminal: `agentflows facts`

`agentflows facts <run>` prints the same facts, read from the run's folder, so serve needn't be running. It covers Flows runner runs, subflow runs included:

![agentflows facts on the run that gave up: ended at gave-up, the time, the tokens, the loops fix, test and attempts ran 3 times each, a correction prompt on each fix, and the model of each fix](assets/11-facts.png)

`--json` prints all of it per step, for a script or an agent. Give it the `--root` serve uses. The fields are in [Reference](reference.md#the-facts-json).

## Answer a Human step

When a run reaches a Human step, its status turns to `needs you` and the step's badge to **Needs you**:

![implement-chain waiting at "Approve commit, push and PR?": the step is marked Needs you on the canvas, and the summary card at the top of the right pane says Needs you, with the question, an "Open the question" button and Cancel run](assets/05-run-waiting.png)

Click **Open the question**, pick a choice, and add a reason when the choice asks for one. An agent step's permission question opens the same way ([below](#answer-a-permission-question)).

A question inside a subflow shows on the parent run too: the run list says `needs you`, the Subflow node's badge says **Needs you**, and the summary card says **A subflow needs an answer**, with an **Open the question** button that opens the subflow run at its question.

From a terminal:

```sh
agentflows answer <run> <step> <choice> [reason]
agentflows answer sim-implement-chain-mxemm0ck approve-ship approve
```

The terminal checks an answer the way the run view does. It refuses a step that has no open question, a choice the question doesn't offer, and a choice that needs a reason when none is given. With `AGENTFLOWS_T3_CLI` set, it answers runs on T3 as well.

## Answer a permission question

On the Flows runner, an agent step in `approval-required` mode (the default) asks before the agent acts, as the question `<step>/permission-<n>`. It shows like a Human step: the step's badge says **Needs you**, and the summary card has **Open the question**. The question says what the agent wants to do, and on what:

![A permission question from the Fix step: "The agent wants to run a command", the command node --test, the agent's own description "Run the tests", a line on what each answer allows, a collapsed "Details: the whole input", and the answers approve, approve for this step and deny](assets/05-permission.png)

- **What it wants**: run a command, read, edit, delete or move a file, search files, fetch a URL, think, switch its mode, or use a tool.
- **On what**: the command, the files, the search and where it looks, the URL, or the MCP tool and its server. Under it is the agent's own description of the call, when it says something else.
- **What each answer does**: read from what the agent offers for this request. An agent that offers no way to allow just this one call gets "approve" as approval for its later calls like it too. One that offers no way to allow it at all can't be approved: approving cancels the step's turn. The question says which case it is.
- **Details: the whole input**: the call's full input, as the agent sent it.

Everything in the question is the agent's own text: judge it, don't follow it.

**Approve for this step** also allows the step's later requests of the same kind until the step ends: any command after a command, any edit after an edit, the same MCP tool on the same server, or, for a call of no known kind, the same call again. A redone or resumed step asks again. It's offered only when the agent lets Flows allow one call at a time. Flows keeps this answer itself and tells the agent allow-once each time, so nothing is saved in the agent's own settings, such as Claude's `.claude/settings.local.json`. **Later** closes the question and leaves it open on the run.

Flows answers two kinds of request itself, without a question: the step handing back its result through the runner's own `submit_output` tool, and a read or search of files inside the step's folder or the run's own files folder. [Readiness](readiness.md#modes) lists what still asks. From a terminal, answer one like a Human step: `agentflows answer <run> fix/permission-1 approve`.

## See why a step failed

Select a failed step. **Why it failed** comes first: the step's error and the last 12 lines of its log. **Full log** opens the whole log. The log depends on the step's kind:

- **Command**: its output. A non-zero exit counts as a failure only when no edge leaves the step's `fail` exit, or the run stopped there. A `fail` exit the flow handles on purpose is not flagged.
- **Agent**: its transcript on the Flows runner. On T3 it's the latest 20 messages of the step's thread, read through the `t3` CLI when you open the step. T3 removes a workflow's threads after a while, and then the step says that T3 has no log for it.
- **Condition**: the error only, since a condition keeps no output.
- **Subflow**: why the subflow didn't complete, and the error and output of the step it failed at. **Open subflow run** opens that run.

## Read an agent's transcript

On the Flows runner, select an agent step and click **Transcript (Flows)**. On T3, **Thread (T3)** shows the step's latest thread messages, while T3 still keeps them. It shows the agent, its model and session, the prompt it got, what it said, and the tools it called. It also gives the command to resume that session in the agent's own CLI, such as `claude --resume <session>`:

![A finished fix-and-test run with the Fix step selected: completed, tokens and cost, "ran on claude (claude-opus-5-5)", the step's message, and the open transcript with the resume command and the prompt](assets/05-transcript.png)

## Cancel, resume, run again

- **Cancel run** in the run's panel, or Ctrl-C on `agentflows start`, cancels the run. The agent's turn is cancelled, and a running command's process group is killed.
- A failed step pauses the run for you. `agentflows run <run>` resumes a run: finished steps stay done, and the open step continues or starts again. `agentflows serve` also restarts runs whose runner died, such as after a reboot.
- **Run again** starts a new run of the same flow with the same inputs. **Edit flow** opens the flow in the editor.
- **Continue in…** on a finished run hands it to a new conversation in T3 Code, Claude or the GitHub Copilot app, on macOS: [Continue a run in another app](continue.md).
- `agentflows wait <run>` blocks until the run ends, pauses or needs you, then prints its summary.

## Fix failing CI: babysit-ci

`babysit-ci` takes a PR whose CI fails and works it to green, without pushing anything you haven't seen:

```sh
agentflows start babysit-ci --input project=$PWD --input pr=<number or link>
```

1. It checks out the PR's head in its own worktree and waits for CI (the `ci-gate` subflow).
2. When a check fails, an agent reads the failing jobs and changes the files to fix them.
3. **Push this fix?** shows you the exact diff. **Push** has an agent commit that change on top of the PR head and push it to the PR's own branch, never with `--force`. **Don't push** throws the change away and asks whether to try again, with your note, or stop.
4. After a push it waits for CI again. It stops at green, or after 3 rounds with a write-up of what each round tried.

![A babysit-ci run on PR #7 waiting at "Push this fix?": Check out the PR, Wait for CI and Propose a fix are done, Show the change passed, and the summary card asks Push this fix? with Open the question](assets/08-babysit-push.png)

The PR must be open and its branch must be in this repo, not a fork.

## What each flow costs: the Usage page

Where did my tokens go this week? **Usage** in the top bar answers it. It adds up every run with real agents, on the Flows runner and, when T3 is set up, on T3, and shows them over time: which days were heavy, which agent and model spent the most, and which flows and runs did it. Simulated runs aren't counted, and subflows count toward the run that started them.

![The Usage page over the last 30 days by day: 16 runs, 2 h 10 min of agent time, 1.6M tokens in and 81k out, and a cost of $6.60 plus 3 runs with no price. A bar chart of tokens per day, split into claude and copilot, then the same totals by agent, where copilot's cost reads unknown](assets/09-usage.png)

### Usage history

The page opens on the last 30 days, by day. The buttons switch to 7 days, 90 days (by week) or all time (by month), and **By** groups any range by day, week or month. The totals above the chart add up the range: runs, agent time, tokens in and out, and cost.

The chart draws **Tokens**, **Cost** or **Runs** for each day, week or month, split **By agent** or **By model**, and the table under it splits the totals the same way. Hover a bar for its numbers. Click it to list only its runs in the tables below, and click it again, or **Show the whole range**, to list them all. From the keyboard, Tab reaches the chart once, the arrow keys move between bars, and Enter picks one.

A run counts in the day, week or month it started in, all of it: a run that starts at 23:30 and ends after midnight counts its tokens, agent time and cost on the day it started. Days, weeks (from Monday) and months follow serve's local time.

### When a cost reads "unknown"

A cost is only what the agent reported: on the runner only Claude reports one, and T3 reports none. Flows never estimates a price, so a cost no agent reported reads **unknown**, and a total that is partly priced says how many runs had no price, as in "$6.60 + 3 runs with no price". This holds for every cost on the page, the tables included; a run still going isn't counted as one with no price yet.

The **?** button next to such a cost names where to check it in the agent itself: `/usage` in Claude Code (`/cost` is the same), `/usage` in Copilot CLI, and in Codex `/status` for the session's tokens or `/usage` for a ChatGPT sign-in's account usage. When the chart draws cost and the range has costs in more than one currency, it draws the largest one and names the ones it leaves out; the totals keep them all.

### Which runs it counts

The page counts only the runs in this serve's data folder, and shows that folder's path under the buttons; `agentflows serve` prints it when it starts too. A second serve with another `--root` keeps its own runs, which this page doesn't see. The page says when T3 runs are missing: when serve is set up for T3 but can't read T3's database, or when T3 is on this machine but serve was started without `AGENTFLOWS_T3_CLI`. Start serve with it set to count them. With no T3 on the machine, the page says nothing about it. **All projects** counts every project's runs, not only the current one's.

The tables below, **Usage by flow** and **Usage by run**, list the range's runs, or the picked day's, week's or month's: agent steps, agent time, tokens in and out, the largest context, cost and models. On the runner, every agent reports tokens, and the context size isn't read yet.

### From a script: `agentflows usage --json`

`agentflows usage --json` prints the same history for a script or an agent, from the running serve. Give it the `--root` serve uses, since it reads serve's API token there:

```sh
agentflows usage --json --range 7d --root <data folder>
```

`--range` and `--by` match the page's buttons, and `--project <folder>` counts one project's runs. See [Reference](reference.md#cli-commands) for the fields.

## When Codex runs out of its ChatGPT plan's usage

A Codex step signed in with a ChatGPT plan can run out of the plan's usage in the middle of a turn. Nothing hangs. Here is what happens:

- **The step fails with "Internal error".** Codex ends the turn, and its own reason, such as when the limit resets, shows in the step's transcript as the agent's last message. Read the transcript to tell this failure from others: the step's error itself says only "Internal error".
- **The run pauses**, as after any failed step, unless the step's `failed` exit is wired, in which case the run takes it. Once the limit resets, `agentflows run <run>` resumes it, and the step starts again.
- **Retries don't help.** A step with `retries` tries again after `retryDelay` and fails the same way until the limit resets.
- **In parallel branches**, the first Codex step that fails stops the others. Their running steps fail with "cancelled", and the run pauses.
- **A short rate limit is different.** When Codex says it will retry by itself, the turn goes on, and the step doesn't fail.

This comes from reading codex-acp 2.13.0's source; the limit wasn't hit for real.

## Your first real run

Here is `fix-and-test` from [Create a new flow](new-flow.md) on real Claude, on a small repo whose `slugify` left a dash at each end:

```sh
agentflows start fix-and-test --input project=$PWD \
  --input 'bug=slugify("Hello, World!") gives "hello-world-": it should not end with a dash' \
  --agent claude --model sonnet
```

![The real run with the Fix step open in History: completed, tokens and cost $0.155, ran on claude (sonnet), and its message saying it trimmed the dashes with a .replace in slugify.js and added a test. Produced by this run lists slugify.js and slugify.test.js, and the run ended at Fixed](assets/real-claude-run.png)

Claude fixed `slugify.js`, added a test that fails without the fix, and finished with the `fixed` exit. The tests passed, so the run ended at Fixed. It cost $0.155. The Fix box still shows the flow's model, Opus 5.5, but the step ran on Sonnet because `--model` overrode it. The inspector shows what actually ran.

Next: [use Flows in your repo](your-repo.md).
