import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { openHome, packageDir } from "../src/home.ts";
import { startServer } from "../src/server/server.ts";
import { ensureWebBuild, publicFiles, sourceFiles, staleReason, STAMP_FILE, webBuildState, writeStamp } from "../src/server/web-build.ts";

/** A source checkout with web/src and the files a build stamps. */
const checkout = () => {
  const root = mkdtempSync(join(tmpdir(), "t3f-web-"));
  mkdirSync(join(root, "web", "src"), { recursive: true });
  mkdirSync(join(root, "src", "model"), { recursive: true });
  writeFileSync(join(root, "package-lock.json"), "{}");
  writeFileSync(join(root, "web", "vite.config.ts"), "export default {}");
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const flows = (r) => r.flows;");
  writeFileSync(join(root, "src", "model", "run.ts"), "export type Run = {};");
  return root;
};

/** Stands in for `vite build web`: writes web/dist and its stamp, as the vite plugin does. */
const fakeBuild = (root: string) => {
  const dist = join(root, "web", "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<html></html>");
  const copied = publicFiles(root).map((f) => join(root, f));
  writeStamp(root, dist, sourceFiles(root, [join(root, "web", "src", "App.tsx"), join(root, "src", "model", "run.ts"), ...copied]));
};

test("a build's stamp lists its source files, without node_modules or virtual modules", () => {
  const root = "/repo";
  assert.deepEqual(
    sourceFiles(root, [
      "/repo/web/src/main.tsx",
      "/repo/web/src/styles.css?inline",
      "/repo/src/model/flow.ts",
      "/repo/node_modules/react/index.js",
      "\0vite/modulepreload-polyfill",
      "/elsewhere/x.ts",
    ]),
    ["package-lock.json", "src/model/flow.ts", "web/src/main.tsx", "web/src/styles.css", "web/vite.config.ts"],
  );
});

test("the installed package has no web/src, so it skips the check", async () => {
  const root = mkdtempSync(join(tmpdir(), "t3f-web-"));
  let built = false;
  assert.equal((await ensureWebBuild(root, { build: () => void (built = true), warn: () => {} })).kind, "packaged");
  assert.equal(built, false);
});

test("web/dist is fresh after a build and stale once a bundled source file changes", () => {
  const root = checkout();
  assert.equal(webBuildState(root).kind, "missing");
  fakeBuild(root);
  assert.equal(webBuildState(root).kind, "fresh");

  // The #77 case: a pull changes the server's API and the page's source, but not web/dist.
  writeFileSync(join(root, "src", "model", "run.ts"), "export type Run = { flows: [] };");
  assert.deepEqual(webBuildState(root), { kind: "stale", missing: [] });
  fakeBuild(root);
  assert.equal(webBuildState(root).kind, "fresh");

  writeFileSync(join(root, "package-lock.json"), '{"lockfileVersion":3}');
  assert.equal(webBuildState(root).kind, "stale");
  fakeBuild(root);

  rmSync(join(root, "web", "src", "App.tsx"));
  assert.deepEqual(webBuildState(root), { kind: "stale", missing: ["web/src/App.tsx"] });
});

test("web/dist is stale once a file is added to web/public, which the build copies but never bundles", () => {
  const root = checkout();
  mkdirSync(join(root, "web", "public"), { recursive: true });
  writeFileSync(join(root, "web", "public", "favicon.svg"), "<svg/>");
  fakeBuild(root);
  assert.equal(webBuildState(root).kind, "fresh");
  mkdirSync(join(root, "web", "public", "icons"));
  writeFileSync(join(root, "web", "public", "icons", "new.png"), "png");
  const state = webBuildState(root);
  assert.deepEqual(state, { kind: "stale", missing: [], added: ["web/public/icons/new.png"] });
  assert.equal(staleReason(state as Parameters<typeof staleReason>[0]), "web/dist was built from other source (new in web/public since: web/public/icons/new.png)");
});

test("a web/dist built before stamps existed counts as stale", () => {
  const root = checkout();
  fakeBuild(root);
  rmSync(join(root, "web", "dist", STAMP_FILE));
  assert.equal(webBuildState(root).kind, "unstamped");
  writeFileSync(join(root, "web", "dist", STAMP_FILE), "not json");
  assert.equal(webBuildState(root).kind, "unstamped");
});

test("serve rebuilds a stale web/dist on start, and leaves a fresh one alone", async () => {
  const root = checkout();
  fakeBuild(root);
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const flows = (r) => r;");
  const warnings: string[] = [];
  let builds = 0;
  const opts = { build: (r: string) => (builds++, fakeBuild(r)), warn: (m: string) => warnings.push(m) };

  assert.equal((await ensureWebBuild(root, opts)).kind, "fresh");
  assert.equal(builds, 1);
  assert.match(warnings.join("\n"), /web\/dist was built from other source; rebuilding it with vite/);

  warnings.length = 0;
  assert.equal((await ensureWebBuild(root, opts)).kind, "fresh");
  assert.equal(builds, 1);
  assert.deepEqual(warnings, []);
});

test("serve warns loudly when the rebuild fails, and still starts", async () => {
  const root = checkout();
  fakeBuild(root);
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const flows = (r) => r;");
  const warnings: string[] = [];
  const state = await ensureWebBuild(root, {
    build: () => {
      throw new Error("vite is not installed; run npm ci");
    },
    warn: (m) => warnings.push(m),
  });
  assert.equal(state.kind, "stale");
  const text = warnings.join("\n");
  assert.match(text, /!! agentflows: web\/dist does not match this checkout's source, and the rebuild failed\./);
  assert.match(text, /!! vite is not installed; run npm ci/);
  assert.match(text, /Run: npm run build:web/);
});

test("a stamped file it can't read warns instead of rejecting", async () => {
  const root = checkout();
  fakeBuild(root);
  rmSync(join(root, "src", "model", "run.ts"));
  mkdirSync(join(root, "src", "model", "run.ts"));
  const warnings: string[] = [];
  const state = await ensureWebBuild(root, { build: () => {}, warn: (m) => warnings.push(m) });
  assert.equal(state.kind, "unreadable");
  assert.match(warnings.join("\n"), /!! web\/dist can't be checked against the source \(EISDIR/);
});

test("a build that exits cleanly but leaves web/dist stale still warns", async () => {
  const root = checkout();
  const warnings: string[] = [];
  assert.equal((await ensureWebBuild(root, { build: () => {}, warn: (m) => warnings.push(m) })).kind, "missing");
  assert.match(warnings.join("\n"), /!! web\/dist has no build/);
});

test("the real vite build stamps the page's source files, including the server types it imports", () => {
  // Into a temp folder, so the repo's own web/dist is left alone.
  const out = mkdtempSync(join(tmpdir(), "t3f-web-dist-"));
  const vite = join(packageDir, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [vite, "build", "web", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: packageDir });
  const stamp = JSON.parse(readFileSync(join(out, STAMP_FILE), "utf8"));
  for (const f of ["package-lock.json", "web/vite.config.ts", "web/index.html", "web/src/main.tsx", "src/model/run.ts"]) assert.ok(stamp.files.includes(f), f);
  assert.ok(!stamp.files.some((f: string) => f.includes("node_modules")));

  const again = mkdtempSync(join(tmpdir(), "t3f-web-dist-"));
  writeStamp(packageDir, again, stamp.files);
  assert.equal(JSON.parse(readFileSync(join(again, STAMP_FILE), "utf8")).hash, stamp.hash);
});

test("serve listens before the rebuild, answers the API during it, and holds pages until it ends", async (t) => {
  let finish = () => {};
  let started = false;
  const rebuildWeb = () => ((started = true), new Promise<void>((r) => (finish = r)));
  const server = startServer({ home: openHome(mkdtempSync(join(tmpdir(), "t3f-web-home-"))), port: 0, workflowsDir: null, t3Cli: null, runAdapters: [], notify: () => {}, rebuildWeb, token: "test-token" });
  t.after(() => server.close());
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.ok(started);

  const during = await fetch(base + "/");
  assert.equal(during.status, 503);
  assert.match(await during.text(), /http-equiv="refresh".*Rebuilding the page/);
  assert.equal((await fetch(base + "/api/settings", { headers: { authorization: "Bearer test-token" } })).status, 200);

  finish();
  await new Promise((r) => setImmediate(r));
  // CI runs the tests before build:web, so the page itself may be the "run build:web first" one.
  assert.doesNotMatch(await (await fetch(base + "/")).text(), /Rebuilding the page/);
});
