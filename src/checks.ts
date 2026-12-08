// `agentflows checks <pr|branch>`: one normalized CI state for a PR or a branch, read from the host and never written to it.
// The normalizing functions are pure, so a CI wait step (#162) and a babysit-ci flow (#163) can reuse them on their own reads.
import { execFile } from "node:child_process";

/** The one answer: every check passed (skipped and neutral count), one failed, one still runs, or there are none. */
export type ChecksState = "passing" | "failing" | "pending" | "none";
/** One check, normalized: `state` is the host's own word for it, kept for the printed line. */
export type Check = { name: string; outcome: "pass" | "fail" | "pending"; state: string; link: string };
export type ChecksResult = { state: ChecksState; checks: Check[] };

/** Exit codes, so a command step's `pass` and `fail` exits work without parsing the output. */
export const CHECKS_EXIT: Record<ChecksState, number> = { passing: 0, failing: 1, pending: 2, none: 3 };
/** Also the exit code when the host could not be read. */
export const CHECKS_ERROR_EXIT = 3;

/** One row of `gh pr checks <pr> --json name,state,bucket,link`. */
export type PrCheckRow = { name: string; state: string; bucket: string; link?: string };
/** One check run of `GET repos/{owner}/{repo}/commits/{ref}/check-runs`. */
export type CheckRun = { name: string; status: string; conclusion: string | null; html_url?: string | null };
/** `GET repos/{owner}/{repo}/commits/{ref}/status`, the combined commit status. */
export type CombinedStatus = { state: string; statuses: { context: string; state: string; target_url?: string | null }[] };

// gh's buckets: pass, fail, pending, skipping, cancel. A cancelled check did not pass, so it fails.
const BUCKET: Record<string, Check["outcome"]> = { pass: "pass", skipping: "pass", fail: "fail", cancel: "fail", pending: "pending" };
const PASSED = new Set(["success", "neutral", "skipped"]);

/** Normalizes `gh pr checks --json name,state,bucket,link` output. An unknown bucket counts as pending, never as passing. */
export function fromPrChecks(rows: PrCheckRow[]): Check[] {
  return rows.map((r) => ({ name: r.name, outcome: BUCKET[r.bucket] ?? "pending", state: r.state, link: r.link ?? "" }));
}

/** Normalizes a commit's check runs and combined status. A run not yet completed is pending; any conclusion but success, neutral or skipped fails. */
export function fromCommit(runs: CheckRun[], status: CombinedStatus | null): Check[] {
  const fromRuns = runs.map((r): Check => {
    const done = r.status === "completed";
    const outcome = !done ? "pending" : PASSED.has(r.conclusion ?? "") ? "pass" : "fail";
    return { name: r.name, outcome, state: (done ? r.conclusion : r.status) ?? r.status, link: r.html_url ?? "" };
  });
  // The combined status says "pending" with no statuses at all, so only the statuses themselves are read.
  const fromStatuses = (status?.statuses ?? []).map((s): Check => ({
    name: s.context,
    outcome: s.state === "success" ? "pass" : s.state === "pending" ? "pending" : "fail",
    state: s.state,
    link: s.target_url ?? "",
  }));
  return [...fromRuns, ...fromStatuses];
}

/** The one state for a set of checks: any failure wins, then anything pending, then passing; no checks is none. */
export function summarize(checks: Check[]): ChecksResult {
  const state: ChecksState = !checks.length ? "none" : checks.some((c) => c.outcome === "fail") ? "failing" : checks.some((c) => c.outcome === "pending") ? "pending" : "passing";
  return { state, checks };
}

/** The printed answer: `checks: <state>`, then one line per failing or pending check, failures first. */
export function renderChecks({ state, checks }: ChecksResult): string {
  const shown = [...checks.filter((c) => c.outcome === "fail"), ...checks.filter((c) => c.outcome === "pending")];
  return [`checks: ${state}`, ...shown.map((c) => `${c.name}\t${c.state.toLowerCase()}\t${c.link}`.trimEnd())].join("\n");
}

/** A GitHub repo: the host (github.com or a GitHub Enterprise host) and owner/name. */
export type Repo = { host: string; owner: string; name: string };

// The one place that maps a project's origin to a host adapter. Only GitHub is read today; another host adds its adapter here.
/** The GitHub repo behind an https origin link (as `originOf` gives it), or null for a known non-GitHub host. Any other host counts as GitHub Enterprise, which gh reads once `gh auth login --hostname <host>` has run. */
export function repoOf(origin: string): Repo | null {
  const m = /^https:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(origin);
  if (!m || /(^|\.)(dev\.azure\.com|visualstudio\.com|gitlab\.com|bitbucket\.org)$/i.test(m[1])) return null;
  return { host: m[1].toLowerCase(), owner: m[2], name: m[3] };
}

/** What the target names: a PR by number or link, or a branch or SHA. */
export type Target = { kind: "pr"; pr: string } | { kind: "ref"; ref: string };
export function targetOf(arg: string): Target {
  const value = arg.trim();
  if (/^#?\d+$/.test(value)) return { kind: "pr", pr: value.replace(/^#/, "") };
  if (/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+(?:[/?#]\S*)?$/i.test(value)) return { kind: "pr", pr: value };
  if (!value || value.startsWith("-") || /[\s\x00-\x1f~^:?*[\\]|\.\.|@\{/.test(value)) throw new Error(`Not a PR number, PR link, branch or SHA: ${JSON.stringify(arg)}`);
  return { kind: "ref", ref: value };
}

/** Runs gh with `args` and resolves with its exit code and output; it never rejects. */
export type Gh = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
export const runGh: Gh = (args) =>
  new Promise((resolve) => {
    execFile("gh", args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 127) : 0;
      resolve({ code, stdout, stderr: stderr || (error && code === 127 ? `gh could not run: ${error.message}` : "") });
    });
  });

const failed = (what: string, r: { stderr: string; stdout: string }): never => {
  throw new Error(`${what} failed: ${(r.stderr || r.stdout).trim() || "no output"}`);
};
const jsonLines = (out: string) => out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const NO_REPO = "No GitHub repo: the project's origin is not a GitHub repo link. Pass --project <repo>";

/**
 * Reads the checks for `target` from GitHub, read only. A PR link names its own repo; a PR number, branch or SHA needs `repo`,
 * from the project's origin. Throws when gh fails, except for gh's "no checks reported", which is the none state.
 */
export async function readChecks(target: Target, repo: Repo | null, gh: Gh = runGh): Promise<ChecksResult> {
  if (target.kind === "pr") {
    const link = target.pr.startsWith("https://");
    if (!link && !repo) throw new Error(`${NO_REPO} or a PR link.`);
    const where = link ? [] : ["-R", `${repo!.host}/${repo!.owner}/${repo!.name}`];
    const r = await gh(["pr", "checks", target.pr, ...where, "--json", "name,state,bucket,link"]);
    if (r.code !== 0) {
      if (/no checks reported/i.test(r.stderr)) return summarize([]);
      failed(`gh pr checks ${target.pr}`, r);
    }
    return summarize(fromPrChecks(JSON.parse(r.stdout || "[]")));
  }
  if (!repo) throw new Error(`${NO_REPO}.`);
  const base = ["api", "--hostname", repo.host, "-H", "Accept: application/vnd.github+json"];
  const path = `repos/${repo.owner}/${repo.name}/commits/${encodeURIComponent(target.ref)}`;
  const runs = await gh([...base, "--paginate", "--jq", ".check_runs[] | {name, status, conclusion, html_url}", `${path}/check-runs?per_page=100`]);
  if (runs.code !== 0) failed(`reading the check runs of ${target.ref}`, runs);
  // shortcut: the combined status lists at most 100 contexts per page; paginate it if a repo ever posts more.
  const status = await gh([...base, "--jq", "{state, statuses: [.statuses[] | {context, state, target_url}]}", `${path}/status?per_page=100`]);
  if (status.code !== 0) failed(`reading the commit status of ${target.ref}`, status);
  return summarize(fromCommit(jsonLines(runs.stdout), JSON.parse(status.stdout)));
}
