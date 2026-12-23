---
name: set-up-agentflows
description: Walk the person through installing and setting up agentflows (npm package agentflows-studio, command agentflows) in the repo they are in, one step at a time, asking before each install. Use when the person asks to set up, install or get started with agentflows or Flows.
---

# Set up agentflows

You set up agentflows in the repo the person is in, step by step. The person does every login. You run the checks, ask the questions in the chat, explain what each command found, and install things only after a yes.

## Rules for the whole session

- **Ask first.** Before a command that installs something, logs in, or writes outside this repo, show the exact command and wait for the person's yes. A yes covers that command only. Never push.
- **The person does every login** (`claude`, `copilot`, `codex`, `gh auth login`, `az login`), in their own terminal. Never ask for, read, print or export a token. Don't open `.env` files, and never set `AZURE_DEVOPS_EXT_PAT`. Never print the API token `agentflows serve` writes (`server.token`), or the `#token=…` part of its link.
- **Use only the versions agentflows prints.** Install agents, skills and plugins with the exact lines `agentflows` prints. Never guess a version.
- **No real-agent runs.** Don't start a flow run on real agents: they spend tokens and can write to the repo. Use the checks below and the simulator only.
- **Nothing leaves the machine.** Don't file issues, post anywhere, or send anything to a service.
- **One step at a time.** After each step, say in a line or two what you found and what comes next. When a step fails, say what to fix and wait; don't skip ahead.

## Steps

### 1. Check the machine

Run `node -v`, `npm -v` and `git rev-parse --show-toplevel`, and check that the repo has a commit (`git log -1 --oneline`). Node must be 24 or newer. If something is missing, say what to install or fix, and stop until the person says it's done.

Done when Node 24+, npm and a git repo with a commit are all there.

### 2. Check the install

The prompt that brought you here installed agentflows globally. Check it with `npm ls -g agentflows-studio` and `agentflows --help`. If it isn't installed, show `npm i -g agentflows-studio@latest` and run it after a yes. If `npm i -g` fails with `EACCES`, npm's global folder isn't writable: point the person to npm's guide on fixing it (https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally), and never suggest `sudo`.

This setup needs a global install, because step 6 copies files out of it. A person who wants `npx` instead can follow the Getting started guide by hand: https://adamtrz.github.io/agentflows/guide/getting-started.

Done when `agentflows --help` prints its commands.

### 3. Agents

Run `agentflows agents`. It finds Claude Code, Copilot and Codex, and opens a session on each one it finds without sending a prompt. Ask which of the three the person wants to use. For each one they want that is missing or can't start:

1. Show the install line `agentflows agents` printed for it, and run it after a yes.
2. Tell the person to log in to it in their own terminal (for example by running `claude` or `copilot` once), and to tell you when it's done.
3. Run `agentflows agents` again.

An agent the person doesn't want can stay missing. If none can start, say that runs on real agents need one, and that the rest of the setup still works with the simulator.

Done when every agent the person wants shows as able to start, or they chose to go on without it.

### 4. The project

Ask where the repo's tickets live: `github` (GitHub Issues), `azure` (Azure Boards) or `none`. Suggest one from `git remote -v`, and the links from the remote's URL: the tickets link (`https://github.com/<owner>/<repo>/issues` for GitHub) and the code link (the repo's web URL).

- **github**: run `gh auth status`. If it isn't signed in, tell the person to run `gh auth login` themselves, and wait.
- **azure**: run `az account show`. If it isn't signed in, tell the person to run `az login` themselves, and wait. Azure Boards also needs `AZURE_DEVOPS_EXT_PAT` in the environment `agentflows serve` starts from: the person sets it in their own shell profile. You never see or set its value.

Then run, with the person's answers in place of the brackets:

```sh
agentflows init --yes --tickets <kind>=<tickets link> --code <code link>
```

For `none`, use `--tickets none`. Always pass `--yes`: without it, `init` waits on a terminal prompt you can't answer.

`init` writes `.agentflows/project.json` in the repo and prints what the tracker still lacks, and which skills each agent lacks with the commands that install them. Read that output to the person, and keep the skill lines for step 5.

Then ask what to do with `.agentflows/project.json`:

- **Commit it**, so the whole team shares it: after a yes, run `git add .agentflows/project.json` and `git commit -m "Set up agentflows" -- .agentflows/project.json`. The `--` path commits only that file, never something the person had already staged. Show both commands at the yes. Never push.
- **Keep it out of git**: after a yes, add `.agentflows/project.json` to `.gitignore`.
- **Leave it as it is**, for the person to decide later.

Done when `init` wrote `.agentflows/project.json` and the person chose what to do with it.

### 5. Skills

Some shipped flows name skills in their steps: `pr` (implement-chain, ticket-to-fix), and `diagnosing-bugs` and `grilling` (investigate-and-decide). A missing skill never stops a run: the step follows the fallback steps in its prompt. List the skills each agent lacks, as `init` printed them, and which flows use them. For each agent, ask the person to pick one:

- **Install them**: run the commands `init` printed for that agent (they install the mattpocock-skills plugin), each after a yes.
- **Use my own skill**: ask the skill's name, and which missing skill it stands in for. Then offer one of these:
  - A repo skill named after the missing one, which points at theirs. For `pr`, that is `.claude/skills/pr/SKILL.md` (Claude Code and Copilot both read `.claude/skills/`), with a `name: pr` front matter and a body that says to follow their skill. Write it after a yes.
  - An edited copy of the flow: in the editor (`agentflows serve`), they open the flow, change the prompt and its skills list, and save it as a personal copy. Then run `agentflows check <flow>`.
- **Skip**: the steps follow their prompts' fallback.

Done when the person chose for each agent, and what they chose is done.

### 6. Optional extras

Ask about each one. Do only the ones the person says yes to.

- **The hand-off skill**, which hands the work in a chat over to a flow. Copy it into the personal skills folder of each CLI the person uses, after a yes:

  ```sh
  skill="$(npm root -g)/agentflows-studio/skills/hand-off-to-a-flow"
  mkdir -p ~/.claude/skills && cp -R "$skill" ~/.claude/skills/     # Claude Code
  mkdir -p ~/.copilot/skills && cp -R "$skill" ~/.copilot/skills/   # Copilot CLI
  ```

- **The GitHub Copilot app canvas**, a panel in the Copilot desktop app with the editor and the live runs. Only if the person uses the Copilot app. After a yes, run:

  ```sh
  sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh"
  ```

  It copies the extension to `~/.copilot/extensions/agentflows` and writes its `config.json`. Then tell the person to restart the Copilot app. Guide: https://adamtrz.github.io/agentflows/guide/copilot-app.

- **T3 Code** as the runner: this is advanced, so don't set it up here. Link its guide: https://adamtrz.github.io/agentflows/guide/reference#t3-code-optional.

Done when the person answered each one.

### 7. Verify

Run `agentflows doctor --yes`, then `agentflows check --runner`. `--yes` keeps `doctor` from asking in the terminal: it only prints the skill install commands, which step 5 already covered. Explain each failure, warning, `skill_not_installed` or substitution note in plain words, with its fix. A substitution note means a flow names a model this machine doesn't have; the first run asks which model to use instead.

Then try a flow in the simulator, which spends no tokens. It reviews whatever is uncommitted in the repo; with nothing uncommitted it still runs and ends, with little to review. Offer:

```sh
agentflows sim two-axis-review --input project=$PWD
```

Say what the run printed: its id, and how it ended.

Done when `doctor` has no failure (or every failure is one the person chose to leave, such as an agent they don't use), and the simulator run ended.

### 8. Finish

List, in short:

- what you installed, with each command;
- every file you wrote or changed, such as `.agentflows/project.json`, `.gitignore` or a skill folder;
- what the person skipped, and how to do it later;
- any login still to do.

Then tell the person to run `agentflows serve` in a terminal and open the link it prints. The link holds the API token, so they open it themselves; don't ask for it. If `serve` stops on an agent that can't start, `agentflows serve --skip-doctor` opens it anyway, for the simulator.

Done when the person has the summary and knows how to start `agentflows serve`.
