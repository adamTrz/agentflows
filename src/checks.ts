// `agentflows checks <pr|branch>`: one normalized CI state for a PR or a branch, read from the host and never written to it.
// The normalizing functions are pure, so a CI wait step (#162) and a babysit-ci flow (#163) can reuse them on their own reads.
import { execFile } from "node:child_process";
import { isGitHubHost } from "./model/host.ts";

/** The one answer: every check passed (skipped and neutral count), one failed, one still runs, or there are none. */
export type ChecksState = "passing" | "failing" | "pending" | "none";
/** One check, normalized: `state` is the host's own word for it, kept for the printed line. */
export type Check = { name: string; outcome: "pass" | "fail" | "pending"; state: string; link: string };
export type ChecksResult = { state: ChecksState; checks: Check[] };

/**
 * Exit codes, so a command step's `pass` and `fail` exits work without parsing the output. `error` (the host could not be read)
 * shares 3 with `none` on purpose (#155): a step routes "no CI" and "could not read CI" alike, and tells them apart by stdout,
 * which has a `checks: none` line only for none; on error stdout is empty and the reason is on stderr.
 */
export const CHECKS_EXIT = { passing: 0, failing: 1, pending: 2, none: 3, error: 3 } as const satisfies Record<ChecksState | "error", number>;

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

// Only GitHub is read today; another host adds its adapter here. Which hosts count as GitHub is the shared table in src/model/host.ts.
/** The GitHub repo behind an https origin link (as `originOf` gives it), or null when the host is not GitHub. */
export function repoOf(origin: string): Repo | null {
  const m = /^https:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(origin);
  if (!m || !isGitHubHost(m[1])) return null;
  return { host: m[1].toLowerCase(), owner: m[2], name: m[3] };
}

/** What the target names: a PR by number or by link (with the link's host), or a branch or SHA. */
export type Target = { kind: "pr"; pr: string; host?: string } | { kind: "ref"; ref: string };
export function targetOf(arg: string): Target {
  const value = arg.trim();
  if (/^#?\d+$/.test(value)) return { kind: "pr", pr: value.replace(/^#/, "") };
  const link = /^https:\/\/([^/\s]+)\/[^/\s]+\/[^/\s]+\/pull\/\d+(?:[/?#]\S*)?$/i.exec(value);
  if (link) return { kind: "pr", pr: value, host: link[1].toLowerCase() };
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

/**
 * The hint appended to a gh failure on `host`, or "". A GitHub Enterprise host needs its own gh login; say so when gh's error
 * reads like a missing or wrong login (HTTP 401 or 403, bad credentials, not logged in, `gh auth`, a token), and not on other
 * failures such as a 422 not found.
 */
export const loginHint = (host: string | undefined, text: string): string =>
  host && host !== "github.com" && /\b40[13]\b|bad credentials|not logged in|\bauth\b|\btoken\b/i.test(text) ? ` (is gh logged in to ${host}? gh auth login --hostname ${host})` : "";
const failed = (what: string, r: { stderr: string; stdout: string }, host?: string): never => {
  const text = (r.stderr || r.stdout).trim() || "no output";
  throw new Error(`${what} failed: ${text}${loginHint(host, text)}`);
};
const jsonLines = (out: string) => out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const NO_REPO = "No GitHub repo: the project's origin is not a GitHub repo link. Pass --project <repo>";

/**
 * Reads the checks for `target` from GitHub, read only. A PR link names its own repo; a PR number, branch or SHA needs `repo`,
 * from the project's origin. Throws when gh fails, except for gh's "no checks reported", which is the none state.
 */
export async function readChecks(target: Target, repo: Repo | null, gh: Gh = runGh): Promise<ChecksResult> {
  if (target.kind === "pr") {
    if (!target.host && !repo) throw new Error(`${NO_REPO} or a PR link.`);
    const where = target.host ? [] : ["-R", `${repo!.host}/${repo!.owner}/${repo!.name}`];
    const r = await gh(["pr", "checks", target.pr, ...where, "--json", "name,state,bucket,link"]);
    if (r.code !== 0) {
      if (/no checks reported/i.test(r.stderr)) return summarize([]);
      failed(`gh pr checks ${target.pr}`, r, target.host ?? repo!.host);
    }
    return summarize(fromPrChecks(JSON.parse(r.stdout || "[]")));
  }
  if (!repo) throw new Error(`${NO_REPO}.`);
  const path = `repos/${repo.owner}/${repo.name}/commits/${encodeURIComponent(target.ref)}`;
  const api = async (what: string, args: string[]) => {
    const r = await gh(["api", "--hostname", repo.host, "-H", "Accept: application/vnd.github+json", ...args]);
    return r.code === 0 ? r.stdout : failed(`reading the ${what} of ${target.ref}`, r, repo.host);
  };
  const runs = await api("check runs", ["--paginate", "--jq", ".check_runs[] | {name, status, conclusion, html_url}", `${path}/check-runs?per_page=100`]);
  // shortcut: the combined status lists at most 100 contexts per page; paginate it if a repo ever posts more.
  const status = await api("commit status", ["--jq", "{state, statuses: [.statuses[] | {context, state, target_url}]}", `${path}/status?per_page=100`]);
  return summarize(fromCommit(jsonLines(runs), JSON.parse(status)));
}
