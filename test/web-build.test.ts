import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureWebBuild, sourceFiles, webBuildState, writeStamp } from "../src/server/web-build.ts";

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
  writeStamp(root, dist, sourceFiles(root, [join(root, "web", "src", "App.tsx"), join(root, "src", "model", "run.ts")]));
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

test("the installed package has no web/src, so it skips the check", () => {
  const root = mkdtempSync(join(tmpdir(), "t3f-web-"));
  let built = false;
  assert.equal(ensureWebBuild(root, { build: () => (built = true), warn: () => {} }).kind, "packaged");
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

test("a web/dist built before stamps existed counts as stale", () => {
  const root = checkout();
  fakeBuild(root);
  rmSync(join(root, "web", "dist", ".source-stamp.json"));
  assert.equal(webBuildState(root).kind, "unstamped");
  writeFileSync(join(root, "web", "dist", ".source-stamp.json"), "not json");
  assert.equal(webBuildState(root).kind, "unstamped");
});

test("serve rebuilds a stale web/dist on start, and leaves a fresh one alone", () => {
  const root = checkout();
  fakeBuild(root);
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const flows = (r) => r;");
  const warnings: string[] = [];
  let builds = 0;
  const opts = { build: (r: string) => (builds++, fakeBuild(r)), warn: (m: string) => warnings.push(m) };

  assert.equal(ensureWebBuild(root, opts).kind, "fresh");
  assert.equal(builds, 1);
  assert.match(warnings.join("\n"), /web\/dist was built from other source; rebuilding it/);

  warnings.length = 0;
  assert.equal(ensureWebBuild(root, opts).kind, "fresh");
  assert.equal(builds, 1);
  assert.deepEqual(warnings, []);
});

test("serve warns loudly when the rebuild fails, and still starts", () => {
  const root = checkout();
  fakeBuild(root);
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const flows = (r) => r;");
  const warnings: string[] = [];
  const state = ensureWebBuild(root, {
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

test("a build that exits cleanly but leaves web/dist stale still warns", () => {
  const root = checkout();
  const warnings: string[] = [];
  assert.equal(ensureWebBuild(root, { build: () => {}, warn: (m) => warnings.push(m) }).kind, "missing");
  assert.match(warnings.join("\n"), /!! web\/dist has no build/);
});
