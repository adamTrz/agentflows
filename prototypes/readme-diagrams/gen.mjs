// PROTOTYPE: writes the hand-drawn SVGs for options B and C into img/.
// Run: node prototypes/readme-diagrams/gen.mjs
import { writeFileSync } from "node:fs";

const out = new URL("./img/", import.meta.url);
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif`;
const ROUND = `'Nunito', 'Avenir Next', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;

// ---------- Option B: editor-card style (the canvas's own node look) ----------
const B = {
  light: { card: "#ffffff", border: "#e4e4e7", text: "#18181b", muted: "#71717a", edge: "#a1a1aa",
    agent: "#2563eb", human: "#db2777", command: "#0d9488", join: "#64748b", end: "#16a34a" },
  dark: { card: "#141417", border: "#2a2a30", text: "#ececee", muted: "#8b8b94", edge: "#5f5f69",
    agent: "#4f8bff", human: "#f472b6", command: "#2dd4bf", join: "#94a3b8", end: "#34c759" },
};

function card(c, x, y, w, kind, name, sub) {
  const h = 64;
  return `<g>
  <rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="8" fill="${c.card}" stroke="${c.border}"/>
  <path d="M${x + 0.5} ${y + 8.5} a8 8 0 0 1 8 -8 h${w - 17} a8 8 0 0 1 8 8" fill="none" stroke="${c[kind]}" stroke-width="3"/>
  <text x="${x + 12}" y="${y + 21}" font-size="10" font-weight="600" letter-spacing=".5" fill="${c[kind]}">${kind.toUpperCase()}</text>
  <text x="${x + 12}" y="${y + 39}" font-size="14" font-weight="600" fill="${c.text}">${name}</text>
  <text x="${x + 12}" y="${y + 55}" font-size="11.5" fill="${c.muted}">${sub}</text>
</g>`;
}

function svg(w, h, body, font = FONT, extra = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${font}">${extra}${body}</svg>\n`;
}

const arrowDef = (id, color) =>
  `<defs><marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9 z" fill="${color}"/></marker></defs>`;

function bImplement(c) {
  const W = 130, G = 45, Y = 70, xs = [0, 1, 2, 3, 4].map((i) => 1 + i * (W + G));
  const nodes = [
    ["agent", "Implement", "ticket in"],
    ["command", "npm test", "pass · fail"],
    ["agent", "Review", "clean · findings"],
    ["human", "Ship it?", "approve · changes"],
    ["end", "PR opened", "ending"],
  ].map(([k, n, s], i) => card(c, xs[i], Y, W, k, n, s)).join("");
  const fwd = ["pass", "clean", "approve"];
  let edges = "";
  for (let i = 0; i < 4; i++) {
    const x1 = xs[i] + W, x2 = xs[i + 1];
    edges += `<path d="M${x1} ${Y + 38} H${x2 - 1}" stroke="${c.edge}" stroke-width="1.5" marker-end="url(#a)"/>`;
    if (i > 0) edges += `<text x="${(x1 + x2) / 2}" y="${Y + 31}" font-size="10.5" text-anchor="middle" fill="${c.muted}">${fwd[i - 1]}</text>`;
  }
  // loops back to Implement, nested above the row
  const back = [[1, 52, 101, "fail"], [2, 36, 86, "findings"], [3, 20, 71, "changes"]];
  for (const [i, lvl, land, label] of back) {
    const sx = xs[i] + W / 2;
    edges += `<path d="M${sx} ${Y} V${lvl + 6} q0 -6 -6 -6 H${land + 6} q-6 0 -6 6 V${Y - 1}" fill="none" stroke="${c.edge}" stroke-width="1.5" marker-end="url(#a)"/>`;
    edges += `<text x="${sx - 10}" y="${lvl - 5}" font-size="10.5" text-anchor="end" fill="${c.muted}">${label}</text>`;
  }
  return svg(830, 136, edges + nodes, FONT, arrowDef("a", c.edge));
}

function bReview(c) {
  const W = 118, G = 24, col = (i) => 1 + i * (W + G);
  const top = 6, bot = 90, mid = 48;
  const n = [
    [0, mid, "command", "Read diff", "pr or base"],
    [1, top, "agent", "Standards", "review"],
    [1, bot, "agent", "Spec", "review"],
    [2, top, "agent", "Check claims", "standards"],
    [2, bot, "agent", "Check claims", "spec"],
    [3, mid, "join", "Both checked", "all branches in"],
    [4, mid, "agent", "Merge, verify", "against the code"],
    [5, top, "end", "Clean", "ending"],
    [5, bot, "end", "Has findings", "ending"],
  ];
  const nodes = n.map(([i, y, k, name, sub]) => card(c, col(i), y, W, k, name, sub)).join("");
  const e = (x1, y1, x2, y2) => {
    const mx = (x1 + x2) / 2;
    return y1 === y2
      ? `<path d="M${x1} ${y1} H${x2 - 1}" fill="none" stroke="${c.edge}" stroke-width="1.5" marker-end="url(#a)"/>`
      : `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2 - 1} ${y2}" fill="none" stroke="${c.edge}" stroke-width="1.5" marker-end="url(#a)"/>`;
  };
  const cy = (y) => y + 38;
  let edges = "";
  edges += e(col(0) + W, cy(mid), col(1), cy(top)) + e(col(0) + W, cy(mid), col(1), cy(bot));
  edges += e(col(1) + W, cy(top), col(2), cy(top)) + e(col(1) + W, cy(bot), col(2), cy(bot));
  edges += e(col(2) + W, cy(top), col(3), cy(mid)) + e(col(2) + W, cy(bot), col(3), cy(mid));
  edges += e(col(3) + W, cy(mid), col(4), cy(mid));
  edges += e(col(4) + W, cy(mid), col(5), cy(top)) + e(col(4) + W, cy(mid), col(5), cy(bot));
  return svg(830, 160, edges + nodes, FONT, arrowDef("a", c.edge));
}

// ---------- Option C: the site hero (prototype 4 blocks, moving dashes) ----------
const C = {
  light: { ink: "#1d1b2e", muted: "#5f5b78", agent: "#7c6cff", human: "#ff8a5c", cmd: "#2bb5a0", end: "#e5487a", on: "#ffffff" },
  dark: { ink: "#e7e4f7", muted: "#a9a5c2", agent: "#8b7dff", human: "#ff9670", cmd: "#33c4ae", end: "#f05a8a", on: "#ffffff" },
};

function cHero(c) {
  const W = 116, H = 52, G = 60, Y = 96, xs = [0, 1, 2, 3, 4].map((i) => 5 + i * (W + G));
  const blocks = [["agent", "Implement"], ["cmd", "npm test"], ["agent", "Review"], ["human", "Ship it?"], ["end", "PR opened"]];
  const style = `<style>
  .e{fill:none;stroke:${c.ink};stroke-width:2;stroke-dasharray:6 5;animation:f 1.2s linear infinite}
  .b{stroke:${c.ink};stroke-width:2}
  .t{font:800 15px ${ROUND};fill:${c.on}}
  .l{font:600 11.5px ui-monospace,'SF Mono',Menlo,monospace;fill:${c.muted}}
  @keyframes f{to{stroke-dashoffset:-22}}
  @media (prefers-reduced-motion:reduce){.e{animation:none}}
</style>`;
  let edges = "", labels = "";
  for (let i = 0; i < 4; i++) {
    edges += `<path class="e" d="M${xs[i] + W + 2} ${Y + H / 2} H${xs[i + 1] - 3}"/>`;
    if (i > 0) labels += `<text class="l" x="${xs[i] + W + G / 2}" y="${Y + H / 2 - 8}" text-anchor="middle">${["pass", "clean", "approve"][i - 1]}</text>`;
  }
  const back = [[1, 72, 92, "fail"], [2, 48, 68, "findings"], [3, 24, 44, "changes"]];
  for (const [i, lvl, land, label] of back) {
    const sx = xs[i] + W / 2;
    edges += `<path class="e" d="M${sx} ${Y - 2} V${lvl} H${land} V${Y - 3}"/>`;
    labels += `<text class="l" x="${sx - 8}" y="${lvl - 6}" text-anchor="end">${label}</text>`;
  }
  const nodes = blocks.map(([k, t], i) =>
    `<g><rect class="b" x="${xs[i]}" y="${Y}" width="${W}" height="${H}" rx="${k === "end" ? H / 2 : 12}" fill="${c[k]}"/><text class="t" x="${xs[i] + W / 2}" y="${Y + H / 2 + 5}" text-anchor="middle">${t}</text></g>`).join("");
  return svg(830, 156, edges + labels + nodes, ROUND, style);
}

for (const t of ["light", "dark"]) {
  writeFileSync(new URL(`b-implement-${t}.svg`, out), bImplement(B[t]));
  writeFileSync(new URL(`b-review-${t}.svg`, out), bReview(B[t]));
  writeFileSync(new URL(`c-hero-${t}.svg`, out), cHero(C[t]));
}
