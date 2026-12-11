// The site's name, one-line description and address, and the link card's file name and size. The VitePress config and
// `npm run images:brand` (which draws the text onto the card) both import them, so the card and the page head can't
// drift apart.
export const SITE = "https://adamtrz.github.io/agentflows/";
export const TITLE = "Flows";
export const DESCRIPTION = "Draw agent workflows. Run them on Claude, Copilot or Codex, and watch every run live.";
/**
 * The link card: `file` is its name both under docs/public (where the script writes it) and at the site root (where
 * og:image points, as `${SITE}${file}`); og:image:width/height advertise its size.
 */
export const CARD = { file: "social-card.png", width: 1200, height: 630 };
