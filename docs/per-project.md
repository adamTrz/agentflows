# Using agentflows in your own project

Plan, not implemented. Decisions D-pp-1 to D-pp-7 are Adam's (confirmed 2026-12-02); D-pp-6 was changed afterwards to fit PR #16 and waits for his OK. Builds on `docs/publishing.md` (sections 0 and 4) and PR #16 (`publish-npm`), which splits the package from the user data folder. Tickets: #30, #31, #32, #33; all depend on #16 (#32 through #31). This plan describes the design as it stands on top of #16; once #16 merges, re-check the "Depends on PR #16" notes in #30 to #33, since `src/home.ts` may change in review.

## 1. Goal

A developer installs agentflows once, then uses it in any repo:

```sh
npm i -g agentflows            # or npx agentflows
cd ~/code/my-app
agentflows init                # writes the project file, asks only what it cannot detect
agentflows serve               # opens with my-app selected
```

Flows run against that repo with no edits to the flows, and teammates who clone the repo get the same project settings and project flows.

## 2. Today (main after #16)

- One user data folder: `--root`, then `AGENTFLOWS_HOME`, then `~/.agentflows` (`resolveHome` in `src/home.ts`). It holds `config.json`, `flows/` and `runs/`. Worktrees stay at `~/.agentflows/worktrees` (or `AGENTFLOWS_WORKTREES`) whatever `--root` is.
- One global choice of project: `config.json` holds `project` (the last pick) and a `defaults[folder]` map (tickets, code link). `readConfig` and `writeConfig` in `src/home.ts` are the only readers and writers; `writeConfig` is a shallow merge.
- Project suggestions come from scanning the `projectDirs` folders in `config.json`, default `~/Documents/GitHub` (`projectSuggestions` in `src/server/server.ts`).
- One flows folder, `<data>/flows`, seeded with copies of the package's example flows when the folder is new (`openHome`). The CLI's `library()` feeds `check`, `compile`, `install` and `sim`.
- Flows take the repo as an input (`{{input.project}}`). The Start dialog already fills it with the picked project and hides the field (`RunDialog` in `web/src/App.tsx`).
- Runs already remember their repo, worktrees included (`projects.json` in the runs folder, `mainRepo`).

## 3. Proposed shape

### D-pp-1. A committable project folder `.agentflows/` at the repo root

```
my-app/.agentflows/
  project.json      # tickets, code link
  flows/            # project flows (optional), *.flow.json
  sims/             # sim answers for project flows (optional)
```

Replaces the `defaults[folder]` map. A folder, not a single `.flows.json`, so project flows sit next to their settings. Nothing private goes here: no tokens, no run data, no absolute paths. `project.json` keeps today's `tickets` and `code` shapes (section 6); a verify command and a default agent or model wait until something reads them.

The user data folder has the same default name (`~/.agentflows`). A `.agentflows/` folder that is the resolved data folder is never a project, so a dotfiles repo at `$HOME`, or `--root <repo>/.agentflows`, does not turn the data folder into a project.

### D-pp-2. Private data stays in the user folder

Runs, the known-projects list, per-user agent config and any per-project overrides live in the user data folder from #16. Worktrees stay where #16 put them. Never inside the repo. A project's `.agentflows/` is safe to commit as is.

### D-pp-3. The project is found from where you run the command

`serve`, `check`, `compile`, `install` and `sim` walk up from the current folder to the git root. A worktree resolves to its main repo (`mainRepo`), so the main checkout's `.agentflows/` applies and a worktree's own copy is ignored. If that root has `.agentflows/`, it is the active project. (`run <run>` takes a run id, so the project plays no part there.)

Precedence for the active project when `serve` starts: `--project <path>`, then the folder you run it from, then the last pick remembered in `config.json`, then none. Picking another project in the UI switches the active project for that server and is remembered, as today.

Saving project defaults in the UI writes `.agentflows/project.json` in that repo, creating the folder when it is missing; the UI names the file it wrote, so the author knows there is something to commit.

### D-pp-4. Flow library has three layers

Built-in examples (package), user flows (user folder), project flows (`.agentflows/flows`). On an id clash project wins over user, user over built-in. The editor shows each flow's source and saves an edited built-in as a user copy. New flows are saved where the author picks (project or personal; default project when one is active). Saving a project flow as personal warns that the project copy still wins in that project.

An invalid flow in any layer is reported with its path and skipped; it does not hide the others, and `check` exits non-zero.

#16 seeds a new data folder with copies of the examples. Those copies are user flows, so on a seeded folder every example shows as personal, the built-in layer only adds examples from later releases, and improved examples stay shadowed by the old copies. Whether to stop seeding once the built-in layer exists needs Adam (section 8); until then the seeding stays as #16 has it.

Project flows from two repos can share an id, and `install` writes `flow-<id>` into one T3 workflows folder. `install` refuses to replace an installed flow that came from another project and names both; namespacing project flow ids is left for later.

### D-pp-5. The `project` input fills itself

When a flow has an input named `project`, the Start dialog fills it with the active project's root, as it does today with the picked project. Prompts already avoid naming the code host and repo (`gh` reads the remote), so no flow changes are needed for those. The tracker is different: 6 of the 8 example flows call `az boards`. That gap belongs to the platform tables (section 6).

### D-pp-6. Known projects first, folder scan kept

Changed from Adam's D-pp-6, pending his OK. Adam's version dropped the `~/Documents/GitHub` scan. #16 made that scan configurable (`projectDirs`), which answers the "one person's layout" objection, so it stays.

Every project seen by `init` or `serve` is added to the user's known-projects list (`knownProjects` in `config.json`). The project picker shows known projects first, then the `projectDirs` scan. Known projects whose folder is gone are hidden from the picker but kept in the list.

### D-pp-7. `init` writes the project file

`agentflows init` in a repo: detects the git remote and whether `gh` or `az` is installed; asks for the ticket tracker if it cannot tell; writes `.agentflows/project.json`; registers the project. A GitLab or other remote gets its code link, and the tracker is asked from the kinds that exist today (`none`, `azure`, `github`). `--yes` and flags for CI, as in publishing.md section 4. Running it again shows the current values and changes only what you answer.

## 4. Code changes

1. (#30) `src/home.ts` (from #16): `findProject(cwd)`, `readProject(root)`, `writeProject(root, data)`, known projects in `config.json`. It stays the only place that reads or writes settings.
2. (#31) `loadLibrary` takes a list of `{ dir, source }` layers and returns each flow with its source; `install` refuses a cross-project id clash.
3. (#30) Server: `/api/settings` reads the active project (precedence in D-pp-3) and its `project.json`; defaults routes write `project.json`; picker reads known projects, then `projectDirs`.
4. (#30) Migration, lazy and per project: when a project becomes active and its folder exists, has no `project.json` and has a `defaults[folder]` entry in `config.json`, write `project.json` from it and remove that entry (by writing a new `defaults` object, since `writeConfig` merges shallowly). An existing `project.json` is never overwritten; missing folders are skipped. Removing the entry is what makes it run once.
5. (#30, #31) CLI: `--project`; `check`, `compile`, `install` and `sim` use the layered library; `sim` looks in `.agentflows/sims` before the package `sims/`.
6. Editor: source badge on flows and a save target choice (#32), project prefill in the Start dialog (#30).
7. (#33) `init`.

## 5. Tests

- `findProject`: plain repo, nested folder, worktree, no git, `--project` override, the data folder refused as a project.
- `/api/settings` with a project found from the folder, with `--project`, and with only a remembered pick.
- Library layers: precedence on id clash, subflow resolved across layers, an invalid flow reported with its path and not hiding the others, `install` refusing a cross-project clash.
- Migration from `config.json` `defaults`: run twice, the second changes nothing; an existing `project.json` is not overwritten; a missing folder is skipped.
- Start dialog prefill and the editor's save target and badge live in `.ts` helpers so `node --test` can reach them.
- `init`: detection against fixture folders; a rerun with piped stdin where blank answers keep each value.

## 6. Out of scope

- Packaging, compiled JS, `bin` and the user folder location: decided in #16.
- Platform tables (code host and tracker types), including the `az boards` calls in the example flows; `project.json` keeps today's `tickets` and `code` shapes until that spec lands.
- A verify command or default agent or model in `project.json`.
- Sharing runs between teammates.

## 7. Order

Lands after #16, because both touch `cli.ts` and the settings code. Steps 1 to 6 above are one change: #30, #31 and #32 share one PR. If it grows too large to review, stack #31 and #32 on #30 (`docs/agents/workflow.md`). `init` (#33) is a second PR and needs only #30.

## 8. Needs Adam

- **D-pp-6**: keep the `projectDirs` scan next to known projects (as written above), or drop it as originally decided. Recommendation: keep it; #16 already made it configurable.
- **Seeding vs the built-in layer**: stop seeding new data folders once #31 lands, so examples show as built-in and upgrades reach users. Existing seeded copies stay personal. Recommendation: stop seeding in #31.
