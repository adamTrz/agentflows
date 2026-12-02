import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { defaultHome } from "../home.ts";
import { dirname, join } from "node:path";

// shortcut: worktrees stay in ~/.agentflows/worktrees even with --root, because T3-run workflows only see T3's env; pass the folder into the compiled workflow if a custom root needs its own.
export const worktreesRoot = () => process.env.AGENTFLOWS_WORKTREES ?? join(defaultHome(), "worktrees");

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

/**
 * Frees disk from flow worktrees. Idle 7 days and clean: worktree removed, its branch too when it holds no commit
 * found on any other branch or remote. Idle 14 days with uncommitted work: only node_modules goes.
 */
export function sweepWorktrees(root = worktreesRoot(), opts: { cleanDays?: number; dirtyDays?: number } = {}) {
  const { cleanDays = 7, dirtyDays = 14 } = opts;
  const report: { path: string; action: "removed" | "node_modules" | "kept"; reason: string }[] = [];
  if (!existsSync(root)) return report;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    if (!existsSync(join(dir, ".git"))) continue;
    try {
      const dirty = git(dir, "status", "--porcelain") !== "";
      const days = dirty ? dirtyDays : cleanDays;
      if (touchedWithin(dir, days)) {
        report.push({ path: dir, action: "kept", reason: `used in the last ${days} days` });
        continue;
      }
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
