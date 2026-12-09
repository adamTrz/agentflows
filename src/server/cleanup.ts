import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { worktreesRoot } from "../home.ts";
import { dirname, join } from "node:path";

export { worktreesRoot };

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sh = (cmd: string, ...args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

// The worktree a run made for itself, from its "worktree" step.
export function runWorktree(steps: { name: string; result?: unknown }[]): string | null {
  const out = (steps.find((s) => s.name === "worktree")?.result as { output?: string } | undefined)?.output;
  const path = out?.trim().split("\n").pop();
  return path && path.startsWith(worktreesRoot() + "/") ? path : null;
}

// Stops dev servers (Metro and the like) still listening from inside a run's worktree; nothing outside it is touched.
export function stopServersIn(worktree: string): number[] {
  const pids = [...new Set(sh("lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-t").split("\n").filter(Boolean))];
  const stopped: number[] = [];
  for (const pid of pids) {
    const cwd = /^n(.*)$/m.exec(sh("lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"))?.[1];
    if (!cwd || (cwd !== worktree && !cwd.startsWith(worktree + "/"))) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
      stopped.push(Number(pid));
    } catch {}
  }
  return stopped;
}

const DAY = 86_400_000;
// In Node, not find: GNU and BSD find round -mtime/-mmin differently, so the same worktree counted as used on one and idle on the other.
function touchedSince(dir: string, cutoff: number): boolean {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() ? touchedSince(path, cutoff) : entry.isFile() && statSync(path).mtimeMs > cutoff) return true;
  }
  return false;
}
const touchedWithin = (dir: string, days: number) => touchedSince(dir, Date.now() - days * DAY);

// The `.env` and `.env.*` files at a worktree's top that git does not track: copies of the project's secrets (#133).
// A tracked one, such as `.env.example`, stays, and so does anything else (`.envrc`, a folder).
function removeEnvFiles(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isFile() && /^\.env(\..+)?$/.test(entry.name) && !git(dir, "ls-files", "--", entry.name)) rmSync(join(dir, entry.name), { force: true });
}

/**
 * Frees disk from flow worktrees. Idle 7 days and clean: worktree removed, its branch too when it holds no commit
 * found on any other branch or remote. Idle 14 days with uncommitted work: only node_modules goes. An idle worktree loses its
 * untracked `.env` and `.env.*` files first, whether it is kept or removed; one in `keep`, or used within its days, keeps them.
 * `keep` is the worktrees open runs work in: see `sweepKeepingOpenRuns`.
 */
export function sweepWorktrees(root = worktreesRoot(), opts: { cleanDays?: number; dirtyDays?: number; keep?: Set<string> } = {}) {
  const { cleanDays = 7, dirtyDays = 14, keep = new Set() } = opts;
  const report: { path: string; action: "removed" | "node_modules" | "kept"; reason: string }[] = [];
  if (!existsSync(root)) return report;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    if (!existsSync(join(dir, ".git"))) continue;
    if (keep.has(dir)) {
      report.push({ path: dir, action: "kept", reason: "an open run works in it" });
      continue;
    }
    try {
      const isDirty = () => git(dir, "status", "--porcelain") !== "";
      let dirty = isDirty();
      const days = dirty ? dirtyDays : cleanDays;
      if (touchedWithin(dir, days)) {
        report.push({ path: dir, action: "kept", reason: `used in the last ${days} days` });
        continue;
      }
      removeEnvFiles(dir);
      // A copied `.env` the repo does not ignore counted as uncommitted work; with it gone, the worktree may be clean.
      dirty &&= isDirty();
      if (dirty) {
        if (existsSync(join(dir, "node_modules"))) {
          rmSync(join(dir, "node_modules"), { recursive: true, force: true });
          report.push({ path: dir, action: "node_modules", reason: "uncommitted work kept" });
        } else report.push({ path: dir, action: "kept", reason: "uncommitted work" });
        continue;
      }
      const main = dirname(git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));
      const branch = git(dir, "branch", "--show-current");
      git(main, "worktree", "remove", dir);
      if (branch.startsWith("flows/") && !git(main, "rev-list", "-n1", branch, "--not", `--exclude=${branch}`, "--branches", "--remotes"))
        git(main, "branch", "-D", branch);
      git(main, "worktree", "prune");
      report.push({ path: dir, action: "removed", reason: "clean and idle" });
    } catch (e) {
      report.push({ path: dir, action: "kept", reason: (e as Error).message.split("\n")[0] });
    }
  }
  return report;
}

export const SWEEP_EVERY_MS = DAY;

/**
 * The worktrees runner runs that have not ended work in: their flow worktree and their agent steps' folders.
 * A run folder's handoffs.json (src/handoff.ts) is kept on purpose: the sweep removes worktrees, never run folders, and a
 * T3 run's folder that holds only handoffs.json has no run.json, so it is skipped here like any ended run.
 */
export function openRunFolders(runsDir: string) {
  const out = new Set<string>();
  if (!existsSync(runsDir)) return out;
  for (const name of readdirSync(runsDir)) {
    let detail: { run?: { endedAt?: string | null }; steps?: { name: string; result?: unknown; session?: { cwd?: string } }[] };
    try {
      detail = JSON.parse(readFileSync(join(runsDir, name, "run.json"), "utf8"));
    } catch {
      continue;
    }
    if (!detail.run || detail.run.endedAt || !detail.steps) continue;
    const flow = runWorktree(detail.steps);
    if (flow) out.add(flow);
    for (const s of detail.steps) if (s.session?.cwd) out.add(s.session.cwd);
  }
  return out;
}

/**
 * The sweep the server runs: it keeps the worktrees open runner runs work in (`openRunFolders`) and those open T3 runs
 * work in (`t3Folders`, null when no T3 CLI is configured). When T3's runs can't be read, it keeps every worktree,
 * since it can't tell which ones an open T3 run works in.
 */
export async function sweepKeepingOpenRuns(runsDir: string, t3Folders: (() => Promise<Set<string>>) | null, root = worktreesRoot(), opts: { cleanDays?: number; dirtyDays?: number } = {}) {
  let t3: Set<string>;
  try {
    t3 = t3Folders ? await t3Folders() : new Set();
  } catch (e) {
    const t3Error = (e as Error).message.split("\n")[0];
    const reason = `T3's runs could not be read: ${t3Error}`;
    const report = existsSync(root) ? readdirSync(root).filter((name) => existsSync(join(root, name, ".git"))).map((name) => ({ path: join(root, name), action: "kept" as const, reason })) : [];
    return { report, t3Error };
  }
  return { report: sweepWorktrees(root, { ...opts, keep: new Set([...openRunFolders(runsDir), ...t3]) }), t3Error: null };
}
