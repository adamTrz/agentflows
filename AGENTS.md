# Flows

Spec in [SPEC.md](SPEC.md), decisions in [DECISIONS.md](DECISIONS.md). Commands are in `package.json` scripts and `node src/cli.ts --help`.

- **Verify**: `npm run verify` (typecheck, tests, web build) on the Node version in `.node-version`. The pre-commit hook runs the typecheck only. `node --test` cannot import `.tsx`, so logic a test needs lives in a `.ts` file (for example `web/src/models.ts`).
- **Workflow template**: `src/runtime/interpreter.ts` is plain JS inlined into generated T3 workflow files. It only sees T3's globals, so it is excluded from the type-check.
- **Server**: `node src/cli.ts serve` on 127.0.0.1:4747. Before restarting it or reinstalling flows, check `GET /api/runs` for runs in `running` or `waiting`. To wait on a run, use `node src/cli.ts wait <run>` instead of a sleep loop.
- **T3 models**: valid model slugs and effort option ids per provider are in `~/.t3/caches/<provider>.json`. A node with `continueThreadOf` runs on that thread's model.
- **UI checks**: use `preview_snapshot` without `includeImage` to read the page. Take an image only when layout or styling is the question.
