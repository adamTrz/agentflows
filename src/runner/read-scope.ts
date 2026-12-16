// Which permission requests the runner answers itself on a mode that asks (#478, ADR-0006): a read or a search whose
// every path is inside the step's folder or the run's own files folder. Anything else still asks a person.
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { PermissionDetails } from "../model/permission.ts";

/** The tool kinds that only look: they change nothing and run nothing. */
const LOOKING = new Set(["read", "search"]);

/** `path` with symlinks resolved as far as it exists, so a link inside a folder can't point the read outside it. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : resolve(real(up), relative(up, path));
  }
}

const expands = (path: string) => path.startsWith("~") || path.includes("$");

const within = (path: string, folder: string) => {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/**
 * Whether a request only reads or searches, and names paths that are all inside one of `folders`. Relative paths are
 * read against `cwd`. A request that names no path (a search of wherever the agent is) isn't one: the runner can't see
 * what it reads. Nor is one that also carries a command, a URL or an MCP tool, an input key that is neither a path field nor a known
 * read or search option, a path a tool may expand (`~`, `$HOME`),
 * or a search pattern that is absolute or climbs with `..`.
 */
export function readsInside(details: PermissionDetails | undefined, cwd: string, folders: string[]): boolean {
  if (!details?.toolKind || !LOOKING.has(details.toolKind) || !details.paths?.length) return false;
  // A command or a URL means the call does more than read the files it names.
  if (details.command || details.url || details.mcp) return false;
  // An input key the details don't place may name another file: fails closed.
  if (details.unknownKeys?.length) return false;
  // A tool may expand `~` or `$HOME` where resolve() takes them as a folder's name, so such a path counts as outside.
  if (details.paths.some(expands)) return false;
  // A glob pattern can name its own folder (`/home/me/**`, `~/**`, `../**`): a search with one that could leave the path
  // asks. A grep pattern is a regex, so `$` inside one is fine; one that looks like an absolute path asks too.
  if (details.toolKind === "search" && details.pattern && (isAbsolute(details.pattern) || /^[~$]/.test(details.pattern) || /(^|[/\\])\.\.([/\\]|$)/.test(details.pattern))) return false;
  const roots = folders.map((f) => real(resolve(cwd, f)));
  return details.paths.every((p) => {
    const path = real(resolve(cwd, p));
    return roots.some((root) => within(path, root));
  });
}
