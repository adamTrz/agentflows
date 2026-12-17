# Using agentflows in your own project

#30 to #33 are implemented: #30, #31 and #32 in one PR, `init` (#33) in its own. Decisions D-pp-1 to D-pp-8 are Adam's (confirmed 2026-12-02); D-pp-6 was revised to fit PR #16 and reconfirmed the same day. Builds on `docs/publishing.md` (sections 0 and 4) and PR #16 (`publish-npm`), which splits the package from the user data folder. Tickets: #30, #31, #32, #33; all depend on #16 (#32 through #31).

## 1. Goal

A developer installs agentflows once, then uses it in any repo:

```sh
npm i -g agentflows-studio     # or npx agentflows-studio
cd ~/code/my-app
agentflows init                # asks for the ticket tracker, writes the project file, says what the tracker still needs
agentflows serve               # opens with my-app selected
```

Flows run against that repo with no edits to the flows, and teammates who clone the repo get the same project settings and project flows.

## 2. Before #30 (main after #16)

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

`serve`, `check`, `start`, `compile`, `install`, `sim`, `sim save` and `doctor` walk up from the current folder to the git root. A worktree resolves to its main repo (`mainRepo`), so the main checkout's `.agentflows/` applies and a worktree's own copy is ignored. If that root has `.agentflows/`, it is the active project. (`run <run>` takes a run id, so the project plays no part there.)

Precedence for the active project when `serve` starts: `--project <path>`, then the folder you run it from, then the last pick remembered in `config.json`, then none. Picking another project in the UI switches the active project for that server and is remembered, as today.

Saving project defaults in the UI writes `.agentflows/project.json` in that repo, creating the folder when it is missing; the UI names the file it wrote, so the author knows there is something to commit.

### D-pp-4. Flow library has three layers

Built-in examples (package), user flows (user folder), project flows (`.agentflows/flows`). On an id clash user wins over built-in. The editor shows each flow's source and saves an edited built-in as a user copy. A new flow is saved where the author picks (project or personal; default project when one is active); an existing flow is saved to its own layer by default, and only a project flow can be saved to the project (see the #129 change below).

Changed by #129 (security audit F2): a project flow can no longer take a built-in or user id, since a cloned repo could otherwise replace a flow the user knows with its own commands. Such a project file, and a project sim script for a flow the project does not own, is refused: it is listed with both files, and the built-in or user flow stays. The editor does not offer to save a built-in or user flow to the project, and saving a project flow as personal warns that the project copy stops loading. The Start dialog labels a project flow and says its commands run on your machine. Adam on 2026-12-08, in the chief-of-staff thread, replying to "Ship the cheap part first: block the name clash and label project flows in the UI. Add the trust prompt later. I recommend (b) today and (a) in a follow-up.": "agree". The trust prompt is #165.

Added by #165: before a run, install or `compile --out` uses a project flow (the flow itself, or a subflow it reaches), the project's flow and sim files must be trusted as they are now. The first time, and after any of those files changes or a new one appears, the CLI lists every `.agentflows/flows` and `sims` file with its command steps, and its agent steps set to `full-access`, `auto` or `auto-accept-edits` (#288), and asks (`--trust` answers yes; with no terminal, or `CI` set, it stops), and the editor's Start dialog shows the same list with **Trust and start**. The server refuses an untrusted start or install with a 409 that carries the list. The trusted hashes are kept per project root in `config.json` (`trustedProjects`). The code is `src/trust.ts`.

An invalid flow in any layer is reported with its path and skipped; it does not hide the others, and `check` exits non-zero.

Changed by #260: a broken personal file used to hide a working built-in with the same id, so the built-in could not be opened or run. Now the built-in stays in use, and `check`, `compile`, `sim`, `start`, the library list and the editor warn with both files; the sentence lives in `src/model/override.ts`. A save or install that would write over the broken file is refused, so the user's own edits are kept. The choice to keep the built-in and warn is recorded on #260 (2026-12-08, the chief-of-staff chat).

Project flows from two repos can share an id, and `install` writes `flow-<id>` into one T3 workflows folder. `install` refuses to replace an installed flow that came from another project and names both; namespacing project flow ids is left for later.

### D-pp-5. The `project` input fills itself

When a flow has an input named `project`, the Start dialog fills it with the active project's root, as it does today with the picked project. Prompts already avoid naming the code host and repo (`gh` reads the remote), so no flow changes are needed for those. The tracker is different: 6 of the 8 example flows call `az boards`. That gap belongs to the platform tables (section 6).

### D-pp-6. Known projects first, folder scan kept

Confirmed by Adam on 2026-12-02, revised from his first version, which dropped the `~/Documents/GitHub` scan. #16 made that scan configurable (`projectDirs`), which answers the "one person's layout" objection, so it stays.

Every project seen by `init` or `serve` is added to the user's known-projects list (`knownProjects` in `config.json`). The project picker shows known projects first, then the `projectDirs` scan. Known projects whose folder is gone are hidden from the picker but kept in the list.

### D-pp-7. `init` writes the project file

`agentflows init` in a repo: detects the git remote and whether `gh` or `az` is installed; a `*.ghe.com` remote is always GitHub, and any other host the host table doesn't know (a GHE Server host, or a self-hosted GitLab) counts as GitHub only when `gh auth status --hostname <host>` succeeds; asks for the ticket tracker if it cannot tell; writes `.agentflows/project.json`; registers the project. A GitLab or other remote gets its code link, and the tracker is asked from the kinds that exist today (`none`, `azure`, `github`). `--yes` and flags for CI, as in publishing.md section 4. Running it again shows the current values and changes only what you answer.

### D-pp-8. New data folders are not seeded

Confirmed by Adam on 2026-12-02. #16 copies the example flows into a new data folder. Once the built-in layer exists (#31), that stops: a new data folder starts with no user flows, so examples show as built-in and improved examples reach users on upgrade. Copies already seeded stay personal flows.

## 4. Code changes

1. (#30) `src/home.ts` (from #16): `findProject(cwd)`, `readProject(root)`, `writeProject(root, data)`, known projects in `config.json`. It stays the only place that reads or writes settings.
2. (#31) `openHome` stops seeding example flows (D-pp-8); `loadLibrary` takes a list of `{ dir, source }` layers and returns each flow with its source; `install` refuses a cross-project id clash.
3. (#30) Server: `/api/settings` reads the active project (precedence in D-pp-3) and its `project.json`; defaults routes write `project.json`; picker reads known projects, then `projectDirs`.
4. (#30) Migration, lazy and per project: when a project becomes active and its folder exists, has no `project.json` and has a `defaults[folder]` entry in `config.json`, write `project.json` from it and remove that entry (by writing a new `defaults` object, since `writeConfig` merges shallowly). An existing `project.json` is never overwritten; missing folders are skipped. Removing the entry is what makes it run once.
5. (#30, #31) CLI: `--project`; `check`, `compile`, `install` and `sim` use the layered library; `sim` looks in `.agentflows/sims` before the package `sims/` for a project flow, and only in the package `sims/` for a built-in or user flow (#129).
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

Lands after #16, because both touch `cli.ts` and the settings code. Steps 1 to 6 above are one change: #30, #31 and #32 share one PR. If it grows too large to review, stack #31 and #32 on #30 (`docs/agents/pr.md`). `init` (#33) is a second PR and needs only #30.

## 8. Related

- The per-user half of the setup wizard (agents, engine, `init` on first `serve`) was #44, closed as not planned. `docs/publishing.md` section 4 describes `init` as built.
