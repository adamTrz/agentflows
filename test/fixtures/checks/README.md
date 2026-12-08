Recorded `gh` output for `test/checks.test.ts`, read only, from adamTrz/agentflows on 2026-12-08:

- `pr-*.json`: `gh pr checks <pr> --json name,state,bucket,link` (passing #150, failing #111, pending #171; skipped-only is #157's skipped row alone).
- `pr-none.stderr.txt`: what `gh pr checks` prints, exit 1, on a PR with no checks (#158).
- `commit-runs-*.jsonl`: `gh api --paginate --jq '.check_runs[] | {name, status, conclusion, html_url}' repos/{owner}/{repo}/commits/{sha}/check-runs?per_page=100`.
- `commit-status-empty.json`: the same commit's `/status` through `--jq '{state, statuses: [.statuses[] | {context, state, target_url}]}'`.
- `commit-status-hand-made.json` is hand-made in that shape: the repo has no commit statuses to record.

GHE: no GitHub Enterprise instance was at hand, so the GHE path is proven with the `gh` stub #154 prescribes for that case. `test/fake-gh-checks.ts` stands on PATH as `gh`, answers from these fixtures only for the host it is told is logged in, records the host and repo of every call, and fails like gh's HTTP 401 for any other host. The last test in `test/checks.test.ts` runs the CLI against a project whose origin is `git@ghe.example.com:team/app.git`.
