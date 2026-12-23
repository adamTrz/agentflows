# Getting started

Flows needs Node 24 or newer. The npm package is `agentflows-studio`, and its command is `agentflows`.

## Set it up with your agent

Paste this into Claude Code, Copilot or Codex, in the repo you want flows in. Your agent installs Flows, the agents and the skills your flows use, sets up the repo and checks the result.

<SetupBlock />

- It shows each install and asks before it runs it. It never pushes.
- You do every login yourself. It never asks for or reads a token.
- Its checks, `doctor` and a simulator run, spend no tokens, and it never starts a flow on real agents. It sends nothing to a service.

Prefer to do it yourself? The same steps follow.

## Set it up by hand

### 1. Install Flows {#install}

```sh
npm i -g agentflows-studio@latest     # then run `agentflows <command>`
npm ls -g agentflows-studio           # shows the installed version
```

You can also skip the install and run `npx agentflows-studio@latest <command>` instead of `agentflows <command>`.

### 2. Install an agent

```sh
agentflows agents                     # spends no tokens
```

For each agent that's missing, it prints the install line, pinned to the version Flows supports. Then log in to that agent yourself. See [Which agents are here](readiness.md#which-agents-are-here-agentflows-agents).

### 3. Set up your repo

```sh
cd my-app
agentflows init
```

It reads the git remote, asks only what it can't tell, and writes `.agentflows/project.json`. Then it offers to install the skills your flows rely on. See [Use Flows in your repo](your-repo.md).

### 4. Optional: the Copilot app canvas

To run flows from the Copilot app, install its extension in one line:

```sh
sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh"
```

See [Run flows from the Copilot app](copilot-app.md).

T3 Code is optional. Without it, flows run on the built-in Flows runner or in the simulator. See [Run flows in T3](reference.md#t3-code-optional) if you use T3.

## Use it

### Open the editor

```sh
agentflows serve                      # prints http://127.0.0.1:4747/#token=…
```

`serve` runs `agentflows doctor` first: Node 24 or newer, the agents' commands on PATH, and a few other checks. It stops when no agent can start here, and each failure names its fix. To try the editor and the simulator before you install an agent, run `agentflows serve --skip-doctor`.

Open the link `serve` prints. It ends in `#token=…`, the API token, which changes on every start, so a bookmark from an earlier start stops working. The home page lists the flows, and the runs under them.

![The home page: ten built-in flow cards, a new-flow field set to save to project my-app, and two simulated runs in the Runs table, one ended Clean and one waiting with "Needs you: Approve commit, push and PR?". The top bar has the Flows and runs and Usage tabs, and the "Runs use the Flows runner" chip](assets/01-home.png)

- **Flows:** each card names its layer. `built-in` flows ship with the package. Your own flows are `personal`, and flows committed in a repo are `project` ([Use Flows in your repo](your-repo.md)).
- **Project** (top right): the repo runs work in. It lists the repos you ran `agentflows init` in, then the git repos in `~/Documents/GitHub` (set `projectDirs` in `config.json` for other folders), then "Other folder…".
- **Runs:** every run with its status. `needs you` means a Human step or a permission question waits for an answer, in the run or in one of its subflows. Click a run to open its canvas.
- **Usage** (top bar): where your tokens went, day by day, by agent and model. See [The Usage page](running.md#what-each-flow-costs-the-usage-page).
- The chip in the header says where new runs go: "Runs use the Flows runner", or "Runs use the simulator" when `agents.json` is there but doesn't load.

### Try a flow without spending tokens

The simulator runs a flow for real, except that agents answer from a script (`<flow>.sim.json`). Commands still run, and Human steps still wait for you. Run it from a git repo with at least one commit. It reviews whatever is uncommitted, and still runs and ends when nothing is:

```sh
cd my-app
agentflows sim two-axis-review --input project=$PWD
```

That runs `two-axis-review`: two reviews of your local diff in parallel, each claim checked, then one report. The run shows on the home page while it runs. Open it to [watch it live](running.md).

### Where things are kept

Everything Flows writes goes to one data folder: `~/.agentflows`, or `AGENTFLOWS_HOME`, or `--root <folder>`. The [Reference](reference.md#the-data-folder) lists what's in it.

Next: [a tour of a flow](tour.md).
