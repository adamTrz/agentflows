# Flows

Spec in [SPEC.md](SPEC.md), decisions in [DECISIONS.md](DECISIONS.md). Commands: `package.json` scripts and `node src/cli.ts --help`.

- **Verify**: `npm run verify`. Typecheck also runs on pre-commit, but the hook skips it when `node_modules` is missing, as in a fresh worktree. Run `npm ci` to turn it on.
- **Data folder**: `npm run serve` keeps its data in `.sandbox/home`; pass `--root .sandbox/home` to other CLI commands.
- **Before live checks**: `node src/cli.ts doctor <fixture folder>` from the shell the check runs in; `npm run serve` runs it too.
- **Waiting on a run**: `node src/cli.ts wait <run> --root .sandbox/home`. `wait` and `install` read the server's API token from the data folder, so pass the `--root` that serve uses.
- **Replacing an installed flow**: `install` and `compile --out` guard open T3 runs only when `AGENTFLOWS_T3_CLI` is set (for `install`, in the server's environment).
- **UI checks**: `preview_snapshot` without `includeImage`; take an image only when layout or styling is the question.

## Agent skills

### Issue tracker

GitHub Issues on adamTrz/agentflows, via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md`, `docs/adr/` and `DECISIONS.md` at the root. See `docs/agents/domain.md`.

### Workflow

Ticket-to-PR pipeline, ticket claims, merge and release-PR rules, machine safety, flow write limits, PR scoping and stacking: read `docs/agents/workflow.md` before starting a ticket or opening a PR.
