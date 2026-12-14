// The GitHub Pages site (#90): `npm run site:dev`, `npm run site:build`. It builds from docs/ itself, so the guide pages
// on the site and on GitHub are the same files. Only the landing page (docs/index.md), the changelog page and
// docs/guide/ are pages; everything else in docs/ is internal and left out.
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import { CARD, DESCRIPTION, SITE, TITLE } from "./site.ts";

const docs = fileURLToPath(new URL("..", import.meta.url));
const PAGES = new Set(["index.md", "changelog.md", "guide"]);
const REPO = "https://github.com/adamTrz/agentflows";
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

export default defineConfig({
  title: TITLE,
  description: DESCRIPTION,
  base: "/agentflows/",
  cleanUrls: true,
  srcExclude: readdirSync(docs).filter((f) => !f.startsWith(".") && !PAGES.has(f)).map((f) => (f.endsWith(".md") ? f : `${f}/**`)),
  // On GitHub a folder's README.md is its index page; here it is index.html.
  rewrites: { "guide/README.md": "guide/index.md", "guide/assets/README.md": "guide/assets/index.md" },
  // The guide quotes flow templates such as `{{input.project}}` in inline code; Vue must not read them as interpolations.
  markdown: {
    config(md) {
      const inline = md.renderer.rules.code_inline!;
      md.renderer.rules.code_inline = (tokens, i, options, env, self) => inline(tokens, i, options, env, self).replace(/^<code/, "<code v-pre");
    },
  },
  // Markdown links to the MP4s are plain links, which the build doesn't copy (images it does), so copy them next to the pages.
  buildEnd({ outDir }) {
    const from = join(docs, "guide/assets"), to = join(outDir, "guide/assets");
    mkdirSync(to, { recursive: true });
    for (const f of readdirSync(from)) if (f.endsWith(".mp4")) copyFileSync(join(from, f), join(to, f));
  },
  // The link preview card (#326). Unfurlers such as Slack take neither SVG nor a relative og:image, so the card is a PNG
  // at an absolute URL; `npm run images:brand` regenerates it from the logo and DESCRIPTION.
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/agentflows/logo.svg" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:title", content: TITLE }],
    ["meta", { property: "og:description", content: DESCRIPTION }],
    ["meta", { property: "og:url", content: SITE }],
    ["meta", { property: "og:image", content: `${SITE}${CARD.file}` }],
    ["meta", { property: "og:image:width", content: String(CARD.width) }],
    ["meta", { property: "og:image:height", content: String(CARD.height) }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  themeConfig: {
    logo: "/logo.svg",
    nav: [
      { text: "Guide", link: "/guide/getting-started" },
      { text: "Reference", link: "/guide/reference" },
      { text: "Changelog", link: "/changelog" },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "Guide",
          items: [
            { text: "Getting started", link: "/guide/getting-started" },
            { text: "A tour of a flow", link: "/guide/tour" },
            { text: "Create a new flow", link: "/guide/new-flow" },
            { text: "Readiness and substitutions", link: "/guide/readiness" },
            { text: "Run a flow", link: "/guide/running" },
            { text: "Continue a run in another app", link: "/guide/continue" },
            { text: "Hand off to a flow", link: "/guide/hand-off" },
            { text: "Report a problem", link: "/guide/report" },
            { text: "Use Flows in your repo", link: "/guide/your-repo" },
            { text: "The Copilot app canvas", link: "/guide/copilot-app" },
            { text: "Reference", link: "/guide/reference" },
          ],
        },
      ],
    },
    socialLinks: [{ icon: "github", link: REPO }],
    editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
    search: { provider: "local" },
    footer: {
      message: `agentflows-studio ${version} · MIT · Node 24+ · <a href="https://www.npmjs.com/package/agentflows-studio">npm</a> · <a href="${REPO}">GitHub</a>`,
    },
  },
});
