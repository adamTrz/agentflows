import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { CARD, SITE } from "../docs/.vitepress/site.ts";

// The served app and the docs site show the same icon (#326); `npm run images:brand` keeps them in step.
test("the served app's icon is the docs logo", () => {
  assert.equal(readFileSync("web/public/favicon.svg", "utf8"), readFileSync("docs/public/logo.svg", "utf8"));
});

test("every icon the page links to is in web/public, so the build serve ships has it", () => {
  const html = readFileSync("web/index.html", "utf8");
  const hrefs = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="\/([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, ["favicon.svg", "favicon.png", "apple-touch-icon.png"]);
  for (const f of hrefs) assert.ok(existsSync(`web/public/${f}`), f);
});

test("the docs link card is an absolute PNG, as unfurlers need", () => {
  const config = readFileSync("docs/.vitepress/config.mts", "utf8");
  assert.match(config, /property: "og:image", content: `\$\{SITE\}\$\{CARD\.file\}`/);
  assert.match(config, /property: "og:image:width", content: String\(CARD\.width\)/);
  assert.equal(SITE, "https://adamtrz.github.io/agentflows/");
  assert.match(config, /name: "twitter:card", content: "summary_large_image"/);
  // The PNG's own size (IHDR) must match what og:image:width/height advertise.
  const png = readFileSync(`docs/public/${CARD.file}`);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [CARD.width, CARD.height]);
  assert.deepEqual([CARD.width, CARD.height], [1200, 630]);
});
