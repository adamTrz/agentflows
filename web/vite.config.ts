import react from "@vitejs/plugin-react";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { sourceFiles, writeStamp } from "../src/server/web-build.ts";

const root = join(import.meta.dirname, "..");
const publicDir = join(import.meta.dirname, "public");

/** Writes web/dist/.source-stamp.json, which serve checks on start to catch a stale build (#77). web/public (the icons) is copied, not bundled, so it is listed by hand. */
const sourceStamp = (): Plugin => ({
  name: "agentflows-source-stamp",
  apply: "build",
  writeBundle(options) {
    writeStamp(root, options.dir ?? join(import.meta.dirname, "dist"), sourceFiles(root, [...this.getModuleIds(), ...readdirSync(publicDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name))]));
  },
});

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), sourceStamp()],
  server: { proxy: { "/api": "http://127.0.0.1:4747" } },
  build: { outDir: "dist", emptyOutDir: true },
});
