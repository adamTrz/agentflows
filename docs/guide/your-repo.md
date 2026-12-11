# Use Flows in your repo

A repo with a committed `.agentflows/` folder at its git root is a **project**. Its flows, and the settings its flows read, travel with the code. Everyone who clones it gets them.

## Set it up: `agentflows init`

Run it in the repo:

```sh
cd my-app
agentflows init
```

It writes `.agentflows/project.json` from the git remote and from `gh` or `az` on your PATH, and asks only what it can't tell. It also adds the repo to your known projects, so the project picker lists it. `--yes`, or a set `CI`, asks nothing:

```text
$ agentflows init --yes
wrote /private/tmp/flows-demo/my-app/.agentflows/project.json
  tickets: github https://github.com/adamTrz/agentflows-playground
  code:    https://github.com/adamTrz/agentflows-playground
/private/tmp/flows-demo/my-app is a known project in /tmp/flows-demo/data
```

Then, for each agent that can start, it lists the skills the flows declare that the agent lacks, shows the commands that install them, and runs them only on a `y`. With `--yes` it prints them and installs nothing. See [Skills a flow relies on](readiness.md#skills-a-flow-relies-on).

Run it again to change the values. It shows the current ones, and a blank answer keeps each. The editor's **Defaults** button edits the same file.

```text
my-app/.agentflows/
  project.json      # ticket tracker (none, github or azure) and code link
  flows/            # project flows (optional), <id>.flow.json
  sims/             # simulator answers for project flows (optional), <flow>.sim.json
```

`tickets` is how flows such as `implement-chain` read a ticket given as a number, like `12` or `#12`. Run worktrees don't get your gitignored `.env` and `.env.local` unless `project.json` sets `"copyEnv": true`, for a build that needs them (a private registry token, say). Nothing private goes in `.agentflows/`. Runs and your list of known projects stay in your data folder.

## Project flows

Save a new flow **To project** and it goes to `.agentflows/flows/`. Its card on the home page says `project`:

![The home page with project my-app picked: the nine built-in flows, plus Fix and test marked project. The Runs table shows a Fix and test run on "runner · claude" that ended Fixed](assets/06-project-flows.png)

Commit the file like any other code. A project flow can also have a `<flow>.sim.json` in `.agentflows/sims/`, so it can run in the simulator.

## Trusting a project's flows

A project flow's command steps run on your machine, even in a simulated run, so Flows asks before a repo's flows run. The first time you start, install or compile (`--out`) a flow that uses a project flow, the Start dialog, or the command in your terminal, lists every file in the repo's `.agentflows/flows` and `.agentflows/sims` with its command steps and its agent steps set to `full-access`, `auto` or `auto-accept-edits`, which approve their own requests without asking. Read them, then pick **Trust and start**, or answer `y`. Flows records each file's hash in `config.json` in your data folder (`trustedProjects`). When any of those files changes, or a new one appears, it asks again and marks what changed.

In a script or in CI there is no one to ask, so the command stops instead. Pass `--trust` to trust the files it lists and go on. Built-in and personal flows never ask, unless they run a project flow as a subflow.

## Which flow wins: layers

Flows come from three layers:

1. **built-in:** the examples that ship with the package
2. **personal:** your own, in `<data folder>/flows`
3. **project:** the repo's `.agentflows/flows`

When your personal flows and the built-ins share an id, yours wins. A project flow can't take a built-in or personal id, so a cloned repo can't swap a flow you know for its own: `check`, the library and `sim` list such a file with both paths, and the flow you know stays. The same goes for a project sim script for a flow the project doesn't own. The editor shows each flow's layer. Saving keeps a flow in its layer, a new flow saves to the project by default, and an edited built-in flow saves as your own copy.

If a flow file doesn't load, the library lists the file's path and why. When a lower layer has a working flow with the same id, such as the built-in under a broken personal copy, that flow stays in use: `check`, `compile`, `sim`, `start`, the library and the editor warn and name both files. With no flow behind it, the id is missing until you fix the file. `check` exits non-zero for a broken file either way.

## Which repo the commands use

Run `agentflows serve`, `check`, `start`, `sim`, `sim save`, `compile`, `install` or `doctor` anywhere inside the repo, and they use its project. A worktree uses its main checkout's `.agentflows/`. Elsewhere, pass `--project <folder>`. `serve` started outside a project opens on the project last picked in the editor, and the picker at the top of the page switches it.

Next: [the Copilot app canvas](copilot-app.md).
