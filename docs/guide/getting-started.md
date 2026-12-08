# Getting started

## Install

Flows needs Node 26. The npm package is `agentflows-studio`, and its command is `agentflows`. Use 0.4.1 or later. In 0.4.0, agent steps fail when the package comes from npm (#174); the simulator still works. Until 0.4.1 is on npm, run real agents from a checkout instead: `git clone https://github.com/adamTrz/agentflows && cd agentflows && npm ci`, then `node src/cli.ts <command>` in place of `agentflows <command>`.

```sh
npm i -g agentflows-studio@latest     # then run `agentflows <command>`
npm ls -g agentflows-studio           # shows the installed version
```

You can also skip the install and run `npx agentflows-studio@latest <command>` instead of `agentflows <command>`.

T3 Code is optional. Without it, flows run on the built-in Flows runner or in the simulator. See [Run flows in T3](reference.md#t3-code-optional) if you use T3.

## Open the editor

```sh
agentflows serve                      # prints http://127.0.0.1:4747/#token=…
```

`serve` runs `agentflows doctor` first: Node 26, the agents' commands on PATH, and a few other checks. It stops when no agent can start here, and each failure names its fix. To try the editor and the simulator before you install an agent, run `agentflows serve --skip-doctor`.

Open the link `serve` prints. It ends in `#token=…`, the API token, which changes on every start, so a bookmark from an earlier start stops working. The home page lists the flows, and the runs under them.

![The home page: nine built-in flow cards, a new-flow field set to save to project my-app, and two simulated runs in the Runs table, one ended Clean and one waiting with "Needs you: Approve commit, push and PR?"](assets/01-home.png)

- **Flows:** each card names its layer. `built-in` flows ship with the package. Your own flows are `personal`, and flows committed in a repo are `project` ([Use Flows in your repo](your-repo.md)).
- **Project** (top right): the repo runs work in. It lists the repos you ran `agentflows init` in, then the git repos in `~/Documents/GitHub` (set `projectDirs` in `config.json` for other folders), then "Other folder…".
- **Runs:** every run with its status. `needs you` means a Human step waits for an answer. Click a run to open its canvas.
- The header says where new runs go: "Runs use the Flows runner", or "Runs use the simulator" when `agents.json` is there but doesn't load.

## Try a flow without spending tokens

The simulator runs a flow for real, except that agents answer from a script (`<flow>.sim.json`). Commands still run, and Human steps still wait for you. Run it from a git repo with at least one commit and an uncommitted change:

```sh
cd my-app
agentflows sim two-axis-review --input project=$PWD
```

That runs `two-axis-review`: two reviews of your local diff in parallel, each claim checked, then one report. The run shows on the home page while it runs. Open it to [watch it live](running.md).

## Where things are kept

Everything Flows writes goes to one data folder: `~/.agentflows`, or `AGENTFLOWS_HOME`, or `--root <folder>`. The [Reference](reference.md#the-data-folder) lists what's in it.

Next: [a tour of a flow](tour.md).
