// Keeps a source checkout's web/dist in step with its source (#77). `vite build` writes a stamp into web/dist
// naming every source file it bundled and their hash; `serve` checks the stamp on start and rebuilds when it
// no longer matches. The npm package ships no web/src and a dist built from it, so it skips the check.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

export const STAMP_FILE = ".source-stamp.json";

/** Files that change the page without being bundled: the dependency versions and the build config. */
const UNBUNDLED_INPUTS = ["package-lock.json", "web/vite.config.ts"];

type Stamp = { files: string[]; hash: string };

export type WebBuildState =
  | { kind: "packaged" }
  | { kind: "fresh" }
  | { kind: "missing" | "unstamped" }
  | { kind: "stale"; missing: string[]; added?: string[] }
  | { kind: "unreadable"; error: string };

const digest = (root: string, files: string[]): { hash: string; missing: string[] } => {
  const all = createHash("sha256");
  const missing: string[] = [];
  for (const f of files) {
    const file = join(root, f);
    const body = existsSync(file) ? readFileSync(file) : null;
    if (!body) missing.push(f);
    all.update(f).update("\0").update(body ?? "\u0000missing").update("\0");
  }
  return { hash: all.digest("hex"), missing };
};

/** The package-relative source files among a build's module ids: no virtual modules, no node_modules. */
export const sourceFiles = (root: string, moduleIds: Iterable<string>): string[] => {
  const files = new Set(UNBUNDLED_INPUTS);
  for (const id of moduleIds) {
    const path = id.split("?")[0];
    if (id.startsWith("\0") || !isAbsolute(path)) continue;
    const rel = relative(root, path);
    if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("node_modules")) continue;
    files.add(rel.split(sep).join("/"));
  }
  return [...files].sort();
};

/**
 * Every file under web/public, package-relative. Vite copies them into web/dist rather than bundling them, so the build
 * stamps them by hand, and the check lists them again: a file added since the build is in no stamp, so the hash alone
 * would miss it. So any file dropped into web/public, even an untracked one, makes web/dist stale (doctor then warns,
 * or fails under AGENTFLOWS_NO_WEB_BUILD=1), and a test that builds a fake web/dist with a web/public must stamp
 * these files, as fakeBuild in test/web-build.test.ts does.
 */
export const publicFiles = (root: string): string[] => {
  const dir = join(root, "web", "public");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(root, join(d.parentPath, d.name)).split(sep).join("/"))
    .sort();
};

/** Called by the vite build once web/dist is written. */
export const writeStamp = (root: string, distDir: string, files: string[]): void => {
  const stamp: Stamp = { files, hash: digest(root, files).hash };
  writeFileSync(join(distDir, STAMP_FILE), JSON.stringify(stamp, null, 2) + "\n");
};

export const webBuildState = (root: string): WebBuildState => {
  if (!existsSync(join(root, "web", "src"))) return { kind: "packaged" };
  const dist = join(root, "web", "dist");
  if (!existsSync(join(dist, "index.html"))) return { kind: "missing" };
  let stamp: Stamp;
  try {
    stamp = JSON.parse(readFileSync(join(dist, STAMP_FILE), "utf8"));
    if (!Array.isArray(stamp.files) || typeof stamp.hash !== "string") throw new Error("bad stamp");
  } catch {
    return { kind: "unstamped" };
  }
  const now = digest(root, stamp.files);
  const added = publicFiles(root).filter((f) => !stamp.files.includes(f));
  if (now.hash === stamp.hash && !added.length) return { kind: "fresh" };
  return { kind: "stale", missing: now.missing, ...(added.length ? { added } : {}) };
};

export const staleReason = (s: Exclude<WebBuildState, { kind: "packaged" | "fresh" }>): string => {
  switch (s.kind) {
    case "missing":
      return "web/dist has no build";
    case "unstamped":
      return "web/dist has no source stamp, so it may predate the source";
    case "stale":
      return `web/dist was built from other source${s.missing.length ? ` (gone since: ${s.missing.join(", ")})` : ""}${s.added?.length ? ` (new in web/public since: ${s.added.join(", ")})` : ""}`;
    case "unreadable":
      return `web/dist can't be checked against the source (${s.error})`;
  }
};

/** Longer than any vite build of this page; a hung one is killed and serve keeps the page it has. */
const BUILD_TIMEOUT_MS = 120_000;

/**
 * `vite build web`, run with this Node so it works without npm on PATH (as when the Copilot app starts serve).
 * It builds into a folder beside web/dist and swaps it in when done, so a build that fails or is killed
 * leaves the old web/dist in place rather than an emptied one.
 */
const viteBuild = async (root: string): Promise<void> => {
  const vite = join(root, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(vite)) throw new Error("vite is not installed; run npm ci");
  // shortcut: a build killed with SIGKILL leaves web/.dist-building-<pid> behind; nothing sweeps it, and
  // .gitignore spells the same pattern by hand, so rename both together.
  const out = join(root, "web", `.dist-building-${process.pid}`);
  const code = await new Promise<number | null>((done) =>
    spawn(process.execPath, [vite, "build", "web", "--outDir", out, "--emptyOutDir"], { cwd: root, stdio: ["ignore", 2, 2], timeout: BUILD_TIMEOUT_MS })
      .on("error", () => done(null))
      .on("close", done),
  );
  if (code !== 0) {
    rmSync(out, { recursive: true, force: true });
    throw new Error(`the vite build failed or took over ${BUILD_TIMEOUT_MS / 1000}s; its output is above`);
  }
  const dist = join(root, "web", "dist");
  rmSync(dist, { recursive: true, force: true });
  renameSync(out, dist);
};

/**
 * On a source checkout, rebuild web/dist when it doesn't match the source, and warn loudly when that fails,
 * so serve never quietly sends a page built for another server. Never rejects; resolves to the state it
 * leaves web/dist in. Serve calls it once it listens, so the build never holds up its start.
 */
export const ensureWebBuild = async (
  root: string,
  { build = viteBuild, warn = (m: string) => console.error(m) }: { build?: (root: string) => Promise<void> | void; warn?: (m: string) => void } = {},
): Promise<WebBuildState> => {
  // A file the check can't read (EACCES, EISDIR, ...) must not reject: serve calls this in the background.
  const check = (): WebBuildState => {
    try {
      return webBuildState(root);
    } catch (e) {
      return { kind: "unreadable", error: (e as Error).message };
    }
  };
  const before = check();
  if (before.kind === "packaged" || before.kind === "fresh") return before;
  warn(`agentflows: ${staleReason(before)}; rebuilding it with vite…`);
  let error = "";
  try {
    await build(root);
  } catch (e) {
    error = (e as Error).message;
  }
  const after = check();
  if (after.kind === "fresh" || after.kind === "packaged") return after;
  warn(
    [
      "",
      "!! agentflows: web/dist does not match this checkout's source, and the rebuild failed.",
      `!! ${error || staleReason(after)}`,
      "!! The page serve sends may not work with this server. Run: npm run build:web",
      "",
    ].join("\n"),
  );
  return after;
};
