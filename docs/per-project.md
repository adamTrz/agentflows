# Using agentflows in your own project

Plan, not implemented. Decisions D-pp-1 to D-pp-7 are Adam's (confirmed 2026-12-02). Builds on `docs/publishing.md` (sections 0 and 4) and PR #16 (`publish-npm`), which splits the package from the user data folder. Tickets: #30, #31, #32, #33; each depends on #16. Where #16 changed the ground under this plan, the tickets follow #16 and say so.

## 1. Goal

A developer installs agentflows once, then uses it in any repo:

```sh
npm i -g agentflows            # or npx agentflows
cd ~/code/my-app
agentflows init                # writes the project file, asks only what it cannot detect
agentflows serve               # opens with my-app selected
```

Flows run against that repo with no edits to the flows, and teammates who clone the repo get the same project settings and project flows.

## 2. Today

- One global choice of project: `.settings.json` in the package folder holds `project` and a `defaults[folder]` map (tickets, code link) (`src/server/server.ts:378-416`).
- Project suggestions come from scanning `~/Documents/GitHub` (`server.ts:385`).
- One flows folder, `<package>/flows` (`server.ts:145`, `src/cli.ts:30`).
- Flows take the repo as an input (`{{input.project}}`); the user types or picks it per run.
- Runs already remember their repo, worktrees included (`projects.json`, `mainRepo`).

## 3. Proposed shape

### D-pp-1. A committable project folder `.agentflows/` at the repo root

```
my-app/.agentflows/
  project.json      # tickets, code link, verify command, default agent/model (optional)
  flows/            # project flows (optional), *.flow.json
  sims/             # sim answers for project flows (optional)
```

Replaces the `defaults[folder]` map. A folder, not a single `.flows.json`, so project flows sit next to their settings. Nothing private goes here: no tokens, no run data, no absolute paths.

### D-pp-2. Private data stays in the user folder

Runs, worktrees, the known-projects list, per-user agent config and any per-project overrides live in the user data folder from publishing.md section 0 (location still open). Never inside the repo. A project's `.agentflows/` is safe to commit as is.

### D-pp-3. The project is found from where you run the command

`serve`, `check`, `sim` and `run` walk up from the current folder to the git root (through `mainRepo` for worktrees). If that root has `.agentflows/`, it is the active project. `--project <path>` overrides. Outside any project, the server starts with no project selected, as today.

### D-pp-4. Flow library has three layers

Built-in examples (package), user flows (user folder), project flows (`.agentflows/flows`). On an id clash project wins over user, user over built-in. The editor shows each flow's source and saves an edited built-in as a user copy. New flows are saved where the author picks (project or personal; default project when one is active).

### D-pp-5. The `project` input fills itself

When a flow has an input named `project`, the Start dialog prefills it with the active project's root. Prompts already avoid naming hosts or repos (`gh` reads the remote), so no flow changes are needed.

### D-pp-6. Known projects replace the folder scan

Every project seen by `init` or `serve` is added to the user's known-projects list. The project picker shows that list. The `~/Documents/GitHub` scan goes away (it is one person's layout).

### D-pp-7. `init` writes the project file

`agentflows init` in a repo: detects the git remote, `gh`/`glab`/`az`, verify scripts in `package.json`; asks for the ticket tracker if it cannot tell; writes `.agentflows/project.json`; registers the project. `--yes` and flags for CI, as in publishing.md section 4. Running it again shows the current values and changes only what you answer.

## 4. Code changes

1. (#30) `src/config/` (new): `findProject(cwd)`, `readProject(root)`, `writeProject(root, data)`, known-projects list. The only place that reads or writes settings, so the packaging thread's user-folder split plugs in here.
2. (#31) `loadLibrary` takes a list of `{ dir, source }` layers and returns each flow with its source; save routes take a target layer.
3. (#30) Server: `/api/settings` reads the active project from `findProject` and `project.json`; defaults routes write `project.json`; picker reads known projects. Migrate `defaults[folder]` from an old `.settings.json` once, on first start.
4. (#30, #31) CLI: `--project`; `check`/`sim` use the layered library.
5. Editor: source badge on flows and a save target choice (#32), project prefill in the Start dialog (#30).
6. (#33) `init` (after the packaging thread's root split lands).

## 5. Tests

- `findProject`: plain repo, nested folder, worktree, no git, `--project` override.
- Library layers: precedence on id clash, subflow resolved across layers, invalid project flow reported with its path and not hiding the others.
- Settings migration from `.settings.json` runs once and leaves the old file untouched.
- Start dialog prefill lives in a `.ts` helper so `node --test` can reach it.

## 6. Out of scope

- Packaging, compiled JS, `bin`, user folder location (publishing thread).
- Platform tables (code host and tracker types); `project.json` keeps today's `tickets` and `code` shapes until that spec lands.
- Sharing runs between teammates.

## 7. Order

Lands after the packaging thread's root split, because both touch `cli.ts` and the settings code. Steps 1 to 5 above are one change; `init` is a second.
