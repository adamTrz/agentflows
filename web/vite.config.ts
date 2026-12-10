import react from "@vitejs/plugin-react";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { publicFiles, sourceFiles, writeStamp } from "../src/server/web-build.ts";

const root = join(import.meta.dirname, "..");

/** Writes web/dist/.source-stamp.json, which serve checks on start to catch a stale build (#77). web/public is copied, not bundled, so the stamp adds its files. */
const sourceStamp = (): Plugin => ({
  name: "agentflows-source-stamp",
  apply: "build",
  writeBundle(options) {
    writeStamp(root, options.dir ?? join(import.meta.dirname, "dist"), sourceFiles(root, [...this.getModuleIds(), ...publicFiles(root).map((f) => join(root, f))]));
  },
});

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), sourceStamp()],
  server: { proxy: { "/api": "http://127.0.0.1:4747" } },
  build: { outDir: "dist", emptyOutDir: true },
});
