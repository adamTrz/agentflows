import react from "@vitejs/plugin-react";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { sourceFiles, writeStamp } from "../src/server/web-build.ts";

const root = join(import.meta.dirname, "..");
const publicDir = join(import.meta.dirname, "public");

/** Every file under web/public (the icons). Vite copies them into web/dist rather than bundling them, so they are no module ids. */
const copiedPublicFiles = (): string[] =>
  readdirSync(publicDir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));

/** Writes web/dist/.source-stamp.json, which serve checks on start to catch a stale build (#77). The stamp walks web/public too. */
const sourceStamp = (): Plugin => ({
  name: "agentflows-source-stamp",
  apply: "build",
  writeBundle(options) {
    writeStamp(root, options.dir ?? join(import.meta.dirname, "dist"), sourceFiles(root, [...this.getModuleIds(), ...copiedPublicFiles()]));
  },
});

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), sourceStamp()],
  server: { proxy: { "/api": "http://127.0.0.1:4747" } },
  build: { outDir: "dist", emptyOutDir: true },
});
