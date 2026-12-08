<script setup lang="ts">
// The landing page: prototype A's clean docs layout, with prototype D's animated flow diagram as the hero.
// The version, licence and Node line lives in the footer (config.mts), not in the hero.
import { h } from "vue";
import { withBase } from "vitepress";
import runVideo from "../../guide/assets/rec-05-run.mp4";
import runPoster from "../../guide/assets/05-run-done.png";
import drawShot from "../../guide/assets/03-new-flow-done.png";
import realShot from "../../guide/assets/real-claude-run.png";
import waitingShot from "../../guide/assets/05-run-waiting.png";
import projectShot from "../../guide/assets/06-project-flows.png";

// The hero diagram's blocks, drawn twice: one row on wide screens, stacked at phone width. Each block takes its kind's colour token.
// `at` is a block's top-left corner (blocks are `w` wide, 50 high), or the condition diamond's centre and half-width
// (it is 70 high, and its width differs per layout, so its `w` is 0 and unused).
const nodes = [
  { label: "Implement", kind: "agent", w: 120, wide: [30, 35], stacked: [110, 35] },
  { label: "npm test", kind: "cmd", w: 120, wide: [230, 35], stacked: [110, 125] },
  { label: "pass?", kind: "cond", w: 0, wide: [490, 60, 60], stacked: [170, 240, 35] },
  { label: "Approve", kind: "human", w: 120, wide: [560, 140], stacked: [110, 315] },
  { label: "Done", kind: "end", w: 110, wide: [750, 140], stacked: [115, 405] },
];

const FlowNode = (p: { label: string; kind: string; w: number; at: number[] }) => {
  const [x, y, r] = p.at, fill = { fill: `var(--flows-${p.kind})` };
  if (p.kind === "cond") {
    return h("g", { class: "node" }, [
      h("polygon", { points: `${x},${y - 35} ${x + r},${y} ${x},${y + 35} ${x - r},${y}`, style: fill }),
      h("text", { x, y: y + 5, "text-anchor": "middle", class: "dark-text" }, p.label),
    ]);
  }
  return h("g", { class: "node" }, [
    h("rect", { x, y, width: p.w, height: 50, rx: p.kind === "end" ? 25 : 12, style: fill }),
    h("text", { x: x + p.w / 2, y: y + 30, "text-anchor": "middle" }, p.label),
  ]);
};
FlowNode.props = ["label", "kind", "w", "at"];

const steps = [
  { cmd: "agentflows init", title: "Set up the repo", text: "Reads the git remote and asks only the rest. Commit .agentflows/ and the repo's flows travel with it." },
  { cmd: "agentflows check --runner", title: "Check the flows", text: "Validation, and each step's model against the agents on this machine." },
  { cmd: "agentflows sim two-axis-review --input project=$PWD", title: "Try it with no tokens", text: "The simulator answers for the agents; commands run for real." },
  { cmd: "agentflows start <flow>", title: "Run it on real agents", text: "Claude Code, Copilot or Codex over ACP, on the built-in Flows runner." },
];

const feats = [
  { color: "var(--flows-cmd)", title: "Draw a flow", text: "Drag blocks, wire their exits, set prompts and models. A flow is one JSON file you can review in a PR.", img: drawShot, alt: "The fix-and-test flow in the editor", link: "/guide/new-flow" },
  { color: "var(--flows-agent)", title: "Run it on Claude, Copilot or Codex, no T3", text: "The built-in Flows runner drives Claude Code, Copilot and Codex over ACP. T3 Code is optional.", img: realShot, alt: "A real run on Claude: the Fix step done, with its transcript", link: "/guide/running#your-first-real-run" },
  { color: "var(--flows-human)", title: "The Copilot app canvas", text: "The same editor and live canvas next to the Copilot chat. Its agent can start, follow and answer runs.", img: waitingShot, alt: "The run canvas in a browser, waiting on a Human step. The Copilot app canvas shows this same page", link: "/guide/copilot-app" },
  { color: "var(--flows-end)", title: "Flows per repo", text: "agentflows init makes a repo a project. Its flows sit next to the built-ins and your own, and the project's copy wins.", img: projectShot, alt: "The home page with a project flow next to the built-in flows", link: "/guide/your-repo" },
];
</script>

<template>
  <div class="landing">
    <header class="hero">
      <h1>Draw agent workflows.<br />Run them on Claude, Copilot or Codex.</h1>
      <p class="lede">Flows is a visual editor for graphs of Agent, Human, Command, Condition, Join, Subflow and End blocks. Every run shows live on a canvas.</p>
      <div class="cta">
        <a class="btn primary" :href="withBase('/guide/getting-started')">Get started</a>
        <a class="btn" href="https://github.com/adamTrz/agentflows">GitHub</a>
      </div>

      <!-- Wide: one row with loops back to Implement. -->
      <svg class="graph wide" viewBox="0 0 900 230" role="img" aria-label="An example flow: Implement, npm test, pass?, Approve, Done, with a failed test and requested changes going back to Implement">
        <path class="edge" d="M150 60 H230" />
        <path class="edge" d="M350 60 H430" />
        <path class="edge" d="M490 95 V165 H560" />
        <path class="edge" d="M490 25 V12 H90 V35" />
        <path class="edge" d="M680 165 H750" />
        <path class="edge" d="M620 140 V115 H90 V85" />
        <text class="lbl" x="232" y="28">fail → back to Implement</text>
        <text class="lbl" x="498" y="150">pass</text>
        <text class="lbl" x="250" y="108">changes → back to Implement</text>
        <text class="lbl" x="690" y="155">approve</text>
        <FlowNode v-for="n in nodes" :key="n.label" :label="n.label" :kind="n.kind" :w="n.w" :at="n.wide" />
      </svg>

      <!-- Phone width: the same flow stacked top to bottom, loops down the left side. -->
      <svg class="graph stacked" viewBox="0 0 320 520" role="img" aria-label="An example flow, top to bottom: Implement, npm test, pass?, Approve, Done, with a failed test and requested changes going back to Implement">
        <path class="edge" d="M170 85 V125" />
        <path class="edge" d="M170 175 V205" />
        <path class="edge" d="M170 275 V315" />
        <path class="edge" d="M170 365 V405" />
        <path class="edge" d="M135 240 H40 V60 H110" />
        <path class="edge" d="M110 340 H20 V45 H110" />
        <text class="lbl" x="46" y="232">fail</text>
        <text class="lbl" x="178" y="300">pass</text>
        <text class="lbl" x="26" y="332">changes</text>
        <text class="lbl" x="178" y="390">approve</text>
        <FlowNode v-for="n in nodes" :key="n.label" :label="n.label" :kind="n.kind" :w="n.w" :at="n.stacked" />
      </svg>

      <figure class="video">
        <video :src="runVideo" :poster="runPoster" autoplay muted loop playsinline aria-label="A simulated two-axis-review run on the live canvas: steps go from Working to Done and the taken exits turn green"></video>
        <figcaption>A simulated run on the live canvas. No tokens were spent.</figcaption>
      </figure>
    </header>

    <section id="try" class="try">
      <div>
        <h2>Try it</h2>
        <p class="sub">Install it, then open the editor and run canvas on <code>http://127.0.0.1:4747</code>.</p>
      </div>
      <div>
        <div class="term"><code>npm i -g agentflows-studio</code></div>
        <div class="term"><code>agentflows serve</code></div>
        <p class="note">Needs Node 26 and agentflows-studio 0.4.1 or later; until 0.4.1 is on npm, <a :href="withBase('/guide/getting-started#install')">run real agents from a checkout</a>. Or skip the install: <code>npx agentflows-studio@latest serve</code>. With no agent installed yet, <code>serve</code> stops at its machine check; <code>agentflows serve --skip-doctor</code> opens it for the simulator.</p>
      </div>
    </section>

    <section>
      <h2>How to use</h2>
      <p class="sub">From a repo to a running flow in four commands.</p>
      <ol class="steps">
        <li v-for="s in steps" :key="s.cmd">
          <div>
            <h3>{{ s.title }}</h3>
            <p>{{ s.text }}</p>
            <code class="c">{{ s.cmd }}</code>
          </div>
        </li>
      </ol>
    </section>

    <section>
      <h2>What you can do</h2>
      <div class="grid">
        <a v-for="f in feats" :key="f.title" class="card" :href="withBase(f.link)" :style="{ '--c': f.color }">
          <h3><i></i>{{ f.title }}</h3>
          <p>{{ f.text }}</p>
          <img :src="f.img" :alt="f.alt" loading="lazy" />
        </a>
      </div>
    </section>
  </div>
</template>

<style scoped>
.landing { max-width: 1040px; margin: 0 auto; padding: 0 24px 64px; }
.hero { padding: 64px 0 32px; text-align: center; }
h1 { font-size: clamp(32px, 6vw, 54px); line-height: 1.08; letter-spacing: -0.035em; margin: 0 auto 18px; max-width: 960px; font-weight: 700; border: 0; }
.lede { color: var(--vp-c-text-2); font-size: 18px; max-width: 620px; margin: 0 auto 28px; line-height: 1.6; }
.cta { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
.btn { border-radius: 8px; padding: 10px 18px; font-size: 14px; font-weight: 600; text-decoration: none; border: 1px solid var(--vp-c-divider); color: var(--vp-c-text-1); }
.btn.primary { background: var(--vp-c-brand-3); border-color: var(--vp-c-brand-3); color: #fff; }
.graph { width: 100%; max-width: 900px; margin: 40px auto 0; display: block; }
.graph.stacked { display: none; max-width: 320px; }
.graph :deep(.node rect), .graph :deep(.node polygon) { stroke: var(--flows-ink); stroke-width: 2; }
.graph :deep(.node text) { font: 700 14px var(--vp-font-family-base); fill: #fff; }
.graph :deep(.node text.dark-text) { fill: #1d1b2e; font-size: 13px; }
.edge { fill: none; stroke: var(--flows-ink); stroke-width: 2; stroke-dasharray: 6 5; animation: flow 1.2s linear infinite; }
@keyframes flow { to { stroke-dashoffset: -22; } }
@media (prefers-reduced-motion: reduce) { .edge { animation: none; } }
.lbl { font: 600 11px var(--vp-font-family-mono); fill: var(--vp-c-text-2); }
.video { margin: 40px auto 0; max-width: 900px; }
.video video { width: 100%; border-radius: 12px; border: 1px solid var(--vp-c-divider); box-shadow: 0 20px 60px -30px rgba(0, 0, 0, 0.35); display: block; }
.video figcaption { color: var(--vp-c-text-2); font-size: 13px; margin-top: 8px; }
section { padding: 56px 0 0; border-top: 1px solid var(--vp-c-divider); margin-top: 56px; }
h2 { font-size: 28px; letter-spacing: -0.02em; margin: 0 0 8px; font-weight: 700; }
.sub { color: var(--vp-c-text-2); margin: 0 0 24px; }
.try { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; align-items: start; }
.term { background: var(--vp-c-bg-soft); border: 1px solid var(--vp-c-divider); border-radius: 10px; padding: 12px 16px; margin-bottom: 8px; overflow-x: auto; white-space: nowrap; }
.term code::before { content: "$ "; color: var(--vp-c-text-3); }
.note { font-size: 14px; color: var(--vp-c-text-2); margin-top: 12px; }
.steps { list-style: none; counter-reset: s; padding: 0; margin: 0; }
.steps li { counter-increment: s; display: grid; grid-template-columns: 40px 1fr; gap: 16px; padding: 18px 0; border-bottom: 1px solid var(--vp-c-divider); }
.steps li::before { content: counter(s); width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--vp-c-divider); display: grid; place-items: center; font-size: 13px; color: var(--vp-c-text-2); }
.steps h3 { margin: 0 0 4px; font-size: 16px; }
.steps p { margin: 0 0 8px; color: var(--vp-c-text-2); font-size: 14px; }
.c { background: var(--vp-c-bg-soft); border: 1px solid var(--vp-c-divider); border-radius: 6px; padding: 2px 6px; font-size: 13px; overflow-wrap: anywhere; }
.grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 1px; background: var(--vp-c-divider); border: 1px solid var(--vp-c-divider); border-radius: 12px; overflow: hidden; }
.card { background: var(--vp-c-bg); padding: 24px; color: inherit; text-decoration: none; display: block; }
.card:hover h3 { color: var(--vp-c-brand-1); }
.card h3 { margin: 0 0 6px; font-size: 16px; display: flex; align-items: center; gap: 8px; }
.card h3 i { width: 12px; height: 12px; border-radius: 3px; background: var(--c); flex: none; }
.card p { margin: 0 0 16px; color: var(--vp-c-text-2); font-size: 14px; }
.card img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: left top; border-radius: 8px; border: 1px solid var(--vp-c-divider); }
@media (max-width: 720px) {
  .hero { padding: 40px 0 24px; }
  .graph.wide { display: none; }
  .graph.stacked { display: block; }
  .try, .grid { grid-template-columns: 1fr; }
  section { margin-top: 40px; padding-top: 40px; }
}
</style>
