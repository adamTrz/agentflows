# Publishing Flows

Started as a proposal (facts checked 2026-12-01). Sections 0, 2, 3 and 5 are implemented, and `agentflows-studio` is on npm, released through release-please and staged publishing; the per-user half of the wizard (section 4) is #44, and Homebrew (section 6, step 7) is not started.

Agreed by Adam (2026-12-01): npm first, own Homebrew tap second, the versioning and release setup in section 3, the `init` wizard, the command name `agentflows` (npm package `agentflows-studio`, see 5), and one private data folder for everything the app writes (section 0). Still open: the details of the wizard questions.

## 0. Blocker before any channel

Implemented in `src/home.ts`. Before, the CLI set `root` to the package folder and the server wrote `flows/`, `.runs/` and `.settings.json` under it. Installed globally, that is inside `node_modules`, possibly read-only and wiped on upgrade. The split:

- **Package assets** (read-only): `web/dist`, `src/runtime/interpreter.ts` and `src/runtime/runner-shell.js` (read as text by `src/compiler/compile.ts`, so `build:js` copies them into `dist`), example flows and sims.
- **User data folder** (writable): `config.json`, `flows/` and `runs/`. Default `~/.agentflows` (confirmed by Adam 2026-12-01). Override with `--root`, then `AGENTFLOWS_HOME`; both expand a leading `~`. This is the settable root from v2 decision 11. The exception is worktrees: they stay at `~/.agentflows/worktrees` (or `AGENTFLOWS_WORKTREES`) whatever the root; see the `shortcut:` in `src/server/cleanup.ts`.

Project suggestions come from `projectDirs` in `config.json` (default `~/Documents/GitHub`).

## 1. Install channels

| Channel | User effort | Maintainer effort | Verdict |
|---|---|---|---|
| `npx <name>` / `npm i -g <name>` | lowest (needs Node) | low | **Ship first** |
| Homebrew own tap | low (`brew install owner/tap/flows`) | medium (formula bump per release) | Second, optional |
| homebrew-core | lowest on macOS | high, gated | Not yet |
| Single binary (Node SEA) | low, no Node | high (per OS builds, signing) | Later |
| `curl \| sh` | low | medium, trust cost | No |

- **npm.** Node refuses to strip types from `.ts` files under `node_modules` ([Node TypeScript docs](https://nodejs.org/api/typescript.html)), so the package must ship compiled JS. `tsc` (already a devDependency) can emit it with `rewriteRelativeImportExtensions`; no new dependency. `web/dist` (1.9 MB) must be prebuilt and shipped. `engines` says `>=26`; Node 26 is now the latest LTS ([Node releases](https://nodejs.org/en/about/previous-releases)), so this is acceptable, but `node:sqlite` and type stripping also exist on 24, so `>=24` could widen the audience: on Node 24.13 the tests passed and a served sim ran, with an experimental SQLite warning. Kept at `>=26` for now.
- **Homebrew core** requires 75 stars (225 when self-submitted), a repo older than 30 days and stable tagged releases ([Acceptance Policy](https://docs.brew.sh/Package-Acceptance-Policy), [Acceptable Formulae](https://docs.brew.sh/Acceptable-Formulae)). A tap has no gate; its formula can `depends_on "node"` and install the npm tarball.
- **SEA.** `node --build-sea` exists since 25.5, ESM entry supported, assets via `node:sea`, still "Active development"; macOS needs at least ad hoc `codesign` ([SEA docs](https://nodejs.org/api/single-executable-applications.html)). Asset reads would replace `readFileSync` of `web/dist`. **Bun compile** gained `node:sqlite` only in 1.4 ([Bun 1.4](https://bun.com/blog/bun-v1.4)). Skip both until Node-free installs are asked for.

## 2. Package contents

```json
"bin": { "agentflows": "dist/src/cli.js" },
"files": ["dist", "web/dist", "!web/dist/.source-stamp.json", "flows", "sims", "scripts/notifier.applescript"],
"engines": { "node": ">=26" },
"repository": { "type": "git", "url": "git+https://github.com/<owner>/<repo>.git" }
```

The emit keeps the `src/` level because the server imports `web/src/outputs.ts`. `files` is an allowlist, so `research/` (5.1 GB), `.runs/`, `.sandbox/`, `.settings.json`, `node_modules`, `test/`, `docs/` and `scripts/` stay out by construction. Ship `flows/` as the built-in layer (nothing is copied into the user root; `docs/per-project.md`), and `sims/` so the simulator works on first run with no agent installed. Check with `npm pack --dry-run`. `effect` is the only runtime dependency.

## 3. Versioning and releases

- **App**: semver. 0.x for now; v2 shipped as 0.2.x, with the runner working without T3.
- **Flow format**: `"format": "agentflows/v1"` versions the file schema, independent of the app. A breaking schema change gets `v2` and a loader migration; old formats keep loading. Rename the prefix then (see 5), keeping the old one as an alias.
- **Per-flow `version`**: the author's counter for one flow, unrelated to both.
- **Changelog and automation**: release-please. Conventional commits produce a release PR with `CHANGELOG.md` and the version bump; merging tags and creates the GitHub Release; a `build` job, which runs on that push to `main` once release-please reports a release, runs typecheck, tests, `build:web` and `npm pack` with no OIDC token; a separate `publish` job declares the `npm` environment, so it waits for that environment's required reviewer once Adam has set one (section 6, step 5), then runs `npm stage publish` on that tarball, and Adam approves the staged version. Changesets fits multi-package repos; this is one package.
- **Provenance**: use npm trusted publishing from GitHub Actions (`id-token: write`, GitHub-hosted runner, public repo); staging needs npm CLI 11.15.0+ ([staged publishing](https://docs.npmjs.com/staged-publishing)), which the current Node 26.x bundles (26.14.0 ships 11.21.3; 26.0.0 shipped 11.12.1, too old), and the publish job checks it. No stored token; provenance is automatic ([trusted publishers](https://docs.npmjs.com/trusted-publishers), [provenance](https://docs.npmjs.com/generating-provenance-statements)).

## 4. Setup wizard: `<name> init`

Superseded for the per-project half by `docs/per-project.md`: project settings live in a committable `.agentflows/` folder, not `.flows.json`, and `init` is #33. The per-user half below (agents, engine, `init` on first `serve` without config) is #44.

Runs on `init`, and on first `serve` without config. Per-project settings now live in `.agentflows/project.json` (tickets and code link, written by `agentflows init`), and the user's in `config.json` in the data folder.

| Asks | Detects |
|---|---|
| Agents to use, default model per agent | `claude-agent-acp`, `claude`, `copilot`, `codex`, `t3` on PATH; T3 workflows folder |
| Engine: T3 or Flows runner | `AGENTFLOWS_T3_CLI`, T3 present |
| Project folder | current dir if it is a git repo |
| Git host and repo link | `git remote get-url origin`; `gh`, `glab`, `az` on PATH |
| Ticket tracker kind and link | from host (GitHub Issues, Azure Boards) |
| Verify command | `package.json` scripts (`test`, `typecheck`) |
| Where flows live | default user root |

Storage, two files:

- **Per user**: `config.json` in the user data folder (section 0): agents, engine, known projects.
- **Per project**: `.flows.json` at the repo root, committable: tickets, code link, verify command, project flows folder. Replaces the `defaults[folder]` map so teammates share it.

Non-interactive: `init --yes` accepts detected values; flags `--agent`, `--model`, `--project`, `--tickets azure=<url>`, `--verify "<cmd>"`, `--root`; `CI=1` implies `--yes` and never prompts. Use `node:readline` (no new dependency).

## 5. Naming

Rename. "T3" is another product's name, and v2 runs with no T3 at all. `agentflows` and `flowrun` were free on npm then; `flows-cli`, `agent-flows`, `agentgraph`, `flowctl` are taken (registry lookups, 2026-12-01). Chosen: **`agentflows`**. npm then refused `agentflows` at the first publish (2026-12-03, E403 "Package name too similar to existing package agent-flows"), so the npm package is **`agentflows-studio`** (Adam, 2026-12-03). The command, the repo and the data folder stay `agentflows`.

## 6. Release plan

1. Done: split root (section 0), compile step, `files`/`bin`, rename. `init` waits for the per-project config plan.
2. Done: public repo, MIT LICENSE, `repository` in `package.json`.
3. Done (2026-12-03): `agentflows-studio@0.1.0` published by hand from `e4edd6d`, tagged `v0.1.0`. The trusted publisher needs the package to exist first (`npm help trust`).
4. Done (2026-12-03): trusted publisher added (`npm trust github agentflows-studio --repo adamTrz/agentflows --file release.yml --allow-publish`), and GitHub Actions may create pull requests. Run `npm trust` from an interactive terminal: with its output captured, npm cannot show the 2FA sign-in and fails with EOTP. Since #107 the publisher should allow only `npm stage publish`: don't re-run this command with `--allow-publish` (see step 5).
5. Done: release-please (`release-please-config.json`, `.release-please-manifest.json`), `.github/workflows/release.yml`, and `ci.yml` running `npm run verify`, a pack and a global install of the tarball on every PR and push to main. **Owner**: merge the release PR to release from CI. Who may merge which PR is in [agents/workflow.md](agents/workflow.md#merging). Commit and PR title rules are in [agents/workflow.md](agents/workflow.md) step 5.
   **Approve the release.** The trusted publisher allows only `npm stage publish`, so CI stages the version and nothing goes public until Adam approves it with 2FA. Leave "Allow npm publish" unticked on the trusted publisher, as npm advises. Since #132 the `publish` job declares the `npm` GitHub environment, so it waits for that environment's reviewer before it can mint the OIDC token; only `build` runs `npm ci` and the tests.

   **Owner**, before the next release (#132):

   1. Done (2026-12-08): the `npm` environment exists with Adam as required reviewer. Its deployment branches are still unrestricted; limiting them to `main` is in the security settings (#216).
   2. Tie the trusted publisher for `agentflows-studio` to environment `npm`, still allowing only stage publish (package settings at https://www.npmjs.com/package/agentflows-studio/access → Trusted Publisher, the page the wizard opens, or `npm trust` from an interactive terminal). `scripts/setup-repo-security.sh` walks through it (stage 6) and asks you to confirm it, since the GitHub API can't read it.
   3. On npmjs.com, set package access to "Require two-factor authentication and disallow tokens".

   Until step 1 is done, GitHub creates the environment on the first run with no reviewer, so `publish` runs straight after `build` and the only gate is the staged-version approval below. Until step 2 is done, the trusted publisher accepts the job from any environment.

   After merging the release PR:

   1. Once the environment has a reviewer, approve the `publish` job's deployment to `npm` on the Release run's page (**Review deployments**).
   2. Open the Release run's summary. It shows the stage id, or, if it can't read one, the Staged Packages link and npm's staged lines.
   3. Approve the staged version, either on npmjs.com (account settings → **Staged Packages**, https://www.npmjs.com/settings/adamtrz/staged-packages, then **Approve**) or from a terminal with `npm stage approve <stage-id>`. Either one asks for 2FA. The CLI needs npm 11.15.0+ and a login (`npm login`); OIDC tokens can't approve.
   4. Check it is live: `npm view agentflows-studio version`.

   To drop a bad staged version instead, use **Reject** or `npm stage reject <stage-id>`.
6. Smoke test on a clean machine: `npx agentflows-studio serve` and a sim run.
7. Later, **owner**: create `homebrew-tap` repo; apply to homebrew-core once the thresholds are met.

If the publish job fails after release-please has tagged (red verify, npm outage), running the workflow again gives `release_created=false` and publishes nothing. Use "Re-run failed jobs" on the original run instead; it reuses the tarball `build` uploaded, so it works only while that artifact is kept (90 days by default). That runs the workflow file as it was at the release commit, so it can't pick up a fix to `release.yml` merged since. When the failure is in `release.yml` itself, no re-run helps: Adam stages the tagged version by hand from the tag and approves it as in step 5 (this release gets no provenance attestation):

```sh
git fetch --tags && git worktree add /tmp/af-release v<version> && cd /tmp/af-release
npm ci && npm run verify
npx -y npm@latest login                # if not logged in
npx -y npm@latest stage publish        # prints "(staged with id <stage-id>)"
npx -y npm@latest stage approve <stage-id>
cd - && git worktree remove /tmp/af-release
```
