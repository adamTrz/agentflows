# Use Flows in your repo

A repo with a committed `.agentflows/` folder at its git root is a **project**. Its flows, and the settings its flows read, travel with the code. Everyone who clones it gets them.

## Set it up: `agentflows init`

Run it in the repo:

```sh
cd my-app
agentflows init
```

It asks which ticket tracker the project's flows use, and says what each one needs:

- **GitHub Issues** (`github`): `gh` signed in to the repo's host (`gh auth login`).
- **Azure Boards** (`azure`): `AZURE_DEVOPS_EXT_PAT` set in the shell that starts `serve`, and the link to the Azure DevOps org and project. Only runs on Azure Boards projects get the token; runs on other projects don't see it. A run knows its project from the flow's `project` input, so a flow that takes its project another way runs its `az` command steps without the token.
- **none**: no tracker, so flows that read or file tickets can't run.

It suggests the tracker the git remote points at. It asks for the links only when it can't tell them from the remote. Then it writes `.agentflows/project.json`, adds the repo to your known projects so the project picker lists it, and names anything the tracker still lacks. `serve` doesn't start on the project until that is fixed. `--yes`, or a set `CI`, asks nothing:

```text
$ agentflows init --yes
wrote /private/tmp/flows-demo/my-app/.agentflows/project.json
  tickets: github https://github.com/adamTrz/agentflows-playground
  code:    https://github.com/adamTrz/agentflows-playground
/private/tmp/flows-demo/my-app is a known project in /tmp/flows-demo/data
GitHub Issues is set up.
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

![The home page with project my-app picked: the ten built-in flows, plus Fix and test marked project. The Runs table shows a Fix and test run on "runner · claude" that ended Fixed](assets/06-project-flows.png)

Commit the file like any other code. A project flow can also have a `<flow>.sim.json` in `.agentflows/sims/`, so it can run in the simulator.

## Share a flow

Say you built a `release-notes` flow on your own machine. It works because one of its steps follows `changelog-style`, an internal skill that sits in your `~/.claude/skills`. Now the team wants it. Flows gives you two ways to hand it over, and both take the skills with it:

- **Through the repo**, for teammates who clone it: copy the flow into the project and commit it.
- **As one file**, for a repo you don't commit to, or someone outside it: export the flow, send the file, and they import it.

### Through the repo

In the editor, open the flow and pick **Share…**, then **Copy to my-app**. Or from a terminal:

```sh
agentflows copy release-notes --as release-notes-team
```

It writes `.agentflows/flows/release-notes-team.flow.json`, and the flow's sim script into `.agentflows/sims/` when it has one. A project flow can't take a built-in or personal id, so the copy needs a new one; the dialog suggests `<id>-team`.

Then Flows looks at the skills the flow declares. Teammates won't have `changelog-style`, because it is only in your personal skill folder, so the dialog offers to copy it into the repo's skill folder. A skill declared but found in no skill folder at all gets a hint to commit it to the repo, since Flows never guesses where a skill comes from. Commit the flow and the skills, and everyone who pulls gets both.

![The Share flow dialog after Copy to my-app: it wrote release-notes-team.flow.json, notes that team-glossary is declared but in no skill folder and should be committed, and offers Copy skill into .claude/skills for changelog-style, which only you have. Below it, Export to a file](assets/10-share.png)

### As one file

**Export…** in the same dialog downloads one file. From a terminal, this writes `release-notes.agentflows.json`, or the file `--out` names:

```sh
agentflows export release-notes
```

The file holds the flow, its sim script, and the text files of the skills it declares that are in a skill folder here. Your teammate picks **Import…** above the flow list, or runs this, which imports into the project, or into their own flows with `--to personal`:

```sh
agentflows import release-notes.agentflows.json
```

Before it writes anything, the import shows what the flow will run on their machine: its command steps, its agent steps that approve their own requests, and the subflows it runs. It offers each skill in the file that no skill folder there has; nothing is written until they pick **Import**, and a skill is written only if they tick it.

![The Import flow dialog with release-notes.agentflows.json read: it goes into project my-app, its one command step is git log --oneline -20, and changelog-style is ticked to be written into .claude/skills, with its SKILL.md listed](assets/10-import.png)

### The details

Dot-files such as `.env`, links, binary files and files over 256 KB are left out of an export and listed, and an export over 1.9 MB is refused. Flows never reads or writes a skill through a link, or into a `.git` folder. `import` also reads a plain `<id>.flow.json`. `export` never writes through a link at `--out`, and replaces a file there only with `--force`. Subflows aren't in the file: each resolves to the flow with that id already in the importer's library. `import` asks `y/N` before it writes (`--yes` answers yes; with no terminal it stops). An id that any flow file already has is refused: pass `--as <id>`. A project flow that `copy` or `import` writes is new to the project's trust record, so its first run asks you to trust it, as below. A personal flow takes no sim script.

**Skills on the command line.** A step that names a skill committed to the repo gets it on every machine, since each run's worktree is a checkout of the repo. `copy` and `export` list the skills the flow declares that are only in your personal skill folders, such as `~/.claude/skills`, because teammates won't have them. They offer to copy them into the repo's skill folder (the one most of the flow's agents read: `.claude/skills` by default), and copy them only on a `y`. With no terminal to ask on, `copy` and `export` still write the flow or the file, copy no skills, and say how to answer yes. A project `import` offers to write the file's skills that no skill folder here has, also only on a `y`; read them in the file first, since agents follow them. A personal import writes no skills into the repo. `--yes` answers every question, the skills one included, so `import --yes` writes the file's skills unread. Each command runs every check and asks every question before its first write, so a refused one leaves nothing behind and you can run it again. `copy` and `export` also list the subflows only you have. A declared skill found in no skill folder gets a hint to commit it to the repo: Flows never guesses where a skill comes from. See [Skills a flow relies on](readiness.md#skills-a-flow-relies-on).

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
