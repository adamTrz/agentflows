# Readiness and substitutions

A flow is **ready** when it can run: every exit is wired or deliberately left open, every agent has a prompt, every loop is bounded, and so on. Flows checks this in three places: the editor, `agentflows check`, and again when a run starts.

## In the editor

The top bar shows **Ready** or **Not ready · N**, and each block with a problem gets a number. Click the badge for the list. Click an item to select its block ([an example](new-flow.md#4-readiness-as-you-go)).

You can save a flow that isn't ready, but you can't run it. A flow that isn't valid JSON for the format can't be saved at all.

## Which agents are here: `agentflows agents`

```sh
agentflows agents
```

For each agent in the config (`claude`, `copilot` and `codex` by default), it checks that the command is found and that a session opens, then lists the models and modes the agent offers. No prompt is sent, so it spends no tokens:

```text
ready   claude (claude-agent-acp, Claude Agent 0.113.0)
  models: default, opus, fable, sonnet, haiku, …
  mode: default, acceptEdits, plan, auto, bypassPermissions
ready   copilot (copilot --acp, Copilot 1.0.122)
  models: not listed over ACP; set through --model
missing codex: codex-acp is not on PATH; install the Codex ACP adapter, pinned to version 2.13.0:  npm install -g @agentclientprotocol/codex-acp@2.13.0
```

It exits non-zero only when none of them can run. Install the agents you want:

- **Claude Code**, through its ACP adapter: `npm install -g @agentclientprotocol/claude-agent-acp@0.113.0`
- **Copilot**, through `copilot --acp`, which is built into the Copilot CLI
- **Codex**, through its ACP adapter, which brings its own `codex`: `npm install -g @agentclientprotocol/codex-acp@2.13.0`

## Will each step run here: `agentflows check --runner`

```sh
agentflows check --runner             # every flow
agentflows check implement-chain --runner
```

`check` validates each flow and says where it comes from (built-in, personal or project). `--runner` also checks each step, subflows included, against the agent it would run on: is that agent here, does it offer the step's model, and can it enforce the step's mode. Each problem names the step (`nodes[1]` is the second block in the file) and says what to do, such as which `substitutions.json` line to add.

`check` also compares each step's model against T3's model lists, with or without `--runner`. When T3 has no model lists here and `AGENTFLOWS_T3_CLI` isn't set, `check` skips this and says so once, in a `note models_not_checked` line.

`check` also warns about what a flow holds that Flows will ignore, and the Start dialog shows the same notes under **Run on the Flows runner** and **Run in T3**, for the flow you start (`check` also covers the subflows it calls). Neither stops a run:

- `unrendered_template`: a `{{…}}` the renderer leaves as written, such as `{{nodes['x'].message}}`. The agent or the shell gets that text as is. The forms that render are `{{message}}`, `{{input.<id>}}`, `{{nodes.<id>.message}}` and `{{nodes.<id>.exit}}`, optionally with `|sh` or `|raw`.
- `subflow_unknown_key`: a key a subflow block doesn't read, such as `input`. A subflow block reads `flow` and `inputs`; to pass a value under another name, map it in `inputs` ([Run a flow](./running#start-a-run)).

`--agent claude` checks as if every step ran on Claude, and `--agents claude,copilot` leaves the other agents out.

## Skills a flow relies on

A flow, or one of its agent blocks, can list the skills its prompts rely on: `"skills": ["pr", "diagnosing-bugs"]`. A skill on the flow applies to every agent step in it. `implement-chain` and `investigate-and-decide` declare theirs. A declared `pr` counts as installed when the step's agent has `pr` in one of its skill folders or in an enabled plugin, such as Claude's `mattpocock-skills:pr`.

A missing skill never stops a run: the step runs without it, on what its prompt says. Flows says so in three places:

- **`agentflows check`**, with or without `--runner`, prints a `skill_not_installed` warning for each step whose agent lacks a declared skill, with the command that installs it. Without `--runner`, the agent is the one `agents.json` or `substitutions.json` names for the step's model.
- **The Start dialog** shows the same note under **Run on the Flows runner** and **Run in T3**. For T3, the agent is the one `agents.json` maps the step's `instanceId` to.
- **`agentflows init` and `agentflows doctor`** list, for each agent that can start, the declared skills it lacks; `--agents id,...` limits that to those agents.

The skills come from the [mattpocock/skills](https://github.com/mattpocock/skills) plugin, installed through each agent's plugin marketplace. Flows ships no copies. After the list, `init` and `doctor` show the exact commands (the `marketplace add` only when that marketplace isn't added yet) and ask `y/N` before running them:

```text
claude lacks pr, which the flows here declare. These commands install the mattpocock-skills plugin for it:
  claude plugin marketplace add anthropics/claude-plugins-official
  claude plugin install mattpocock-skills@claude-plugins-official --scope user
Install mattpocock-skills for claude by running these commands? (y/N)
```

- **Copilot** gets `copilot plugin marketplace add mattpocock/skills` and `copilot plugin install mattpocock-skills@mattpocock`. After a Copilot install, Flows also offers to turn on auto-update in Copilot's `settings.json` (in `COPILOT_HOME` when set, else `~/.copilot`), and asks first.
- **Other agents**, such as Codex, have no plugin marketplace. Flows prints `npx skills@latest add mattpocock/skills -a <agent>`, which copies the files, and never runs it.
- **A no** is a setting: Flows records the agent in `skills.declined` in `config.json` in the data folder, and `init` and `doctor` stop asking. The warnings stay. To be asked again, remove the agent's id from `skills.declined`.
- **Unattended**: with `--yes`, a set `CI`, or no terminal, `init` and `doctor` print the commands and change nothing. `serve`'s doctor never asks.

Flows installs only the skills it knows a source for, and never guesses one. A skill a step declares that is in no skill folder and no plugin here gets one more line in `check`, `doctor` and the Start dialog: commit it to the repo's skill folder (`.claude/skills` for Claude), so the whole team gets it. Skills committed to the repo count as installed: Claude reads `.claude/skills`, Copilot `.github/skills`, `.agents/skills` and `.claude/skills`, and Codex `.codex/skills` and `.agents/skills`, and every run's worktree is a checkout of the repo. [Share a flow](your-repo.md#share-a-flow) copies your personal skills there.

`verify-ticket` is an example that needs setup: its device step uses the `isolated-device` skill and the `simlock` command, and Flows has no install command for either. Install them yourself to run it; without the skill, the step follows the lease steps in its prompt.

## A model you don't have: substitutions

Flows name exact models. `implement-chain`'s Plan step names Claude's `claude-fable-5-2`, and its Draft PR text step names Copilot's `gpt-6.1-terra`. When your agent doesn't offer that model, or you don't have that agent at all, the run needs a **substitution**: which agent and model to use instead.

The Start dialog asks when you start such a run on the Flows runner:

![The Start dialog for implement-chain on the Flows runner. A note says Draft PR text relies on the pr skill, which copilot does not have installed, with the install command. Under "Some steps cannot run here as written", it asks about claudeAgent/claude-fable-5-2 (Plan): claude doesn't offer that model, and offers claude-opus-5-5 and claude-sonnet-5-5. An agent picker (claude) and a model field are below, then Save and start](assets/04-substitution.png)

Pick an agent and, optionally, a model. Then **Save and start**. The answer is saved in `substitutions.json` in the data folder and used for every flow from then on:

```json
{ "claudeAgent/claude-fable-5-2": "claude/opus", "acpRegistry_github_copilot/gpt-6.1-terra": "claude/sonnet" }
```

The key is the flow's `<instanceId>/<model>`, and the value is `<agent>` or `<agent>/<model>`. You can also edit the file by hand. Each step records any substitution it used, any option it dropped, and the model that ran.

To skip substitutions for a single run, put every step on one agent: pick "Every step on claude" in the Start dialog, or pass `--agent claude [--model sonnet]` to `agentflows start`. Without a model, a step whose flow already names a claude model keeps it. If claude doesn't offer that model here, the step falls back to claude's default model, and `check --runner` warns `model_fallback`. The run page then shows `fell back from <model>` on that step. The Start dialog doesn't warn you yet.

## Modes

Each agent step runs in a **runtime mode**. The default, `approval-required`, turns a permission request into a question on the step's node: approve, approve for this step, or deny ([Answer a permission question](running.md#answer-a-permission-question)). It answers two kinds of request itself. One is the step handing back its result through the runner's own `submit_output` tool, which Codex asks about. The other is a read or search of files inside the step's folder or the run's own files folder, where command steps such as two-axis-review's change keep what later steps read. A read that also runs a command, fetches a URL, names no path, uses `~` or `$` in a path, searches with a pattern that names a folder of its own (one starting with `/`, `~` or `$`, or climbing out with `..`), carries an input field agentflows doesn't recognise or one of the wrong type, or reaches outside those folders (a symlink included) still asks, as does one where the agent offers no way to allow just that call. `auto`, `auto-accept-edits` and `full-access` approve requests themselves. The Start dialog lists each agent step's mode and where it comes from. To change the default for steps that set none, set `runtimeMode` in `config.json` in the data folder.

`check --runner` flags an agent that can't enforce the mode a step needs. Such a step would fail rather than run unasked.

Next: [run a flow](running.md).
