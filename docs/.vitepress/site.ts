// The site's name, one-line description and address. The VitePress config and `npm run images:brand` (which draws
// them onto the link card) both import them, so the card and the page head can't drift apart.
export const SITE = "https://adamtrz.github.io/agentflows/";
export const TITLE = "Flows";
export const DESCRIPTION = "Draw agent workflows. Run them on Claude, Copilot or Codex, and watch every run live.";
/** The link card at docs/public/social-card.png; og:image:width/height advertise this size. */
export const CARD = { file: "social-card.png", width: 1200, height: 630 };
