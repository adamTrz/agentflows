// Regenerates the icon files and the docs link card from docs/public/logo.svg: `npm run images:brand`.
// Rerun it when the logo, or TITLE or DESCRIPTION in docs/.vitepress/site.ts, changes. Needs Chrome: set CHROME
// to its binary when it is not at the macOS default path. The card's text uses the system sans-serif font, so a
// run on another OS can differ by a few pixels.
//
// Writes:
// - web/public/favicon.svg: a copy of the logo, so the served app and the docs show the same icon
// - web/public/favicon.png (48×48) and web/public/apple-touch-icon.png (180×180): for browsers that skip SVG icons
// - docs/public/social-card.png (CARD in docs/.vitepress/site.ts, 1200×630): the og:image link preview card for the docs site
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { CARD, DESCRIPTION as description, TITLE as title } from "../docs/.vitepress/site.ts";
import { painted, withChrome } from "./cdp.ts";

const logo = readFileSync("docs/public/logo.svg", "utf8");
if (!/<svg\b/.test(logo)) throw new Error("docs/public/logo.svg has no <svg> tag");

const page = (body: string, background = "transparent") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:${background};}body{width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;}svg{display:block;}</style></head><body>${body}</body></html>`;
const sized = (px: number) => logo.replace(/<svg\b/, `<svg width="${px}" height="${px}"`);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Shot = { file: string; width: number; height: number; html: string; transparent?: boolean };
const SHOTS: Shot[] = [
  { file: "web/public/favicon.png", width: 48, height: 48, html: page(sized(48)), transparent: true },
  // iOS fills a transparent touch icon with black, so it gets a white tile and room around the logo.
  { file: "web/public/apple-touch-icon.png", width: 180, height: 180, html: page(sized(140), "#ffffff") },
  {
    file: `docs/public/${CARD.file}`,
    width: CARD.width,
    height: CARD.height,
    html: page(
      `<div style="display:flex;flex-direction:column;align-items:center;gap:36px;padding:0 96px;text-align:center;font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;color:#1d1b2e;">
        <div style="display:flex;align-items:center;gap:36px;">${sized(160)}<span style="font-size:136px;font-weight:700;letter-spacing:-3px;">${esc(title)}</span></div>
        <div style="font-size:44px;line-height:1.3;color:#4a475c;max-width:960px;">${esc(description)}</div>
      </div>`,
      "#f7f6fb",
    ),
  },
];

copyFileSync("docs/public/logo.svg", "web/public/favicon.svg");
console.log("wrote web/public/favicon.svg");

await withChrome("agentflows-brand-", async (send) => {
  for (const s of SHOTS) {
    await send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: false });
    // Set on every shot, never left to an earlier one: transparent for the favicon, opaque white otherwise.
    await send("Emulation.setDefaultBackgroundColorOverride", { color: s.transparent ? { r: 0, g: 0, b: 0, a: 0 } : { r: 255, g: 255, b: 255, a: 1 } });
    // Page.navigate returns before the new document commits; painted() waits for it, by the marker in its <title>.
    await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(s.html.replace("<head>", `<head><title>${s.file}</title>`)).toString("base64")}` });
    await painted(send, s.file);
    const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: s.width, height: s.height, scale: 1 } });
    writeFileSync(s.file, Buffer.from(data, "base64"));
    console.log(`wrote ${s.file}`);
  }
});
