<script setup lang="ts">
// The landing page: prototype A's clean docs layout, with prototype D's animated flow diagram as the hero.
// The version, licence and Node line lives in the footer (config.mts), not in the hero.
import { h } from "vue";
import { withBase } from "vitepress";
import SetupDock from "./SetupDock.vue";
import runVideo from "../../guide/assets/rec-05-run.mp4";
import runPoster from "../../guide/assets/05-run-done.png";
import subflowShot from "../../guide/assets/02-subflow.png";
import waitingShot from "../../guide/assets/05-run-waiting.png";
import permissionShot from "../../guide/assets/05-permission.png";
import babysitShot from "../../guide/assets/08-babysit-push.png";
import startShot from "../../guide/assets/04-substitution.png";
import continueShot from "../../guide/assets/05-continue.png";
import usageShot from "../../guide/assets/09-usage.png";
import shareShot from "../../guide/assets/10-share.png";
import reportShot from "../../guide/assets/07-report.png";
import scorecardShot from "../../guide/assets/11-scorecard-card.png";
import factsShot from "../../guide/assets/11-facts.png";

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

// Shipped features only: nothing in flight is advertised here. `pos` moves a tall shot's crop off its top; `dark` fits a
// wide terminal shot whole on its own dark background instead of cropping it; `whole` fits a wide dialog shot whole on a light one.
const feats = [
  { color: "var(--flows-cmd)", title: "Draw a flow, reuse flows inside it", text: "Drag blocks, wire their exits, set prompts and models, and drop in another flow as a Subflow. A flow is one JSON file you review in a PR.", img: subflowShot, alt: "The implement-chain flow in the editor, with its Two-axis review subflow selected", link: "/guide/tour" },
  { color: "var(--flows-human)", title: "Watch it run. Answer only when asked", text: "The run page keeps status, outcome and what the run made in one pane. A long flow tells you the one thing it needs from you, and waits for it.", img: waitingShot, alt: "An implement-chain run waiting at \"Approve commit, push and PR?\", with the question at the top of the right pane", link: "/guide/running#watch-it-live" },
  { color: "var(--flows-human)", title: "Agents ask before they act", text: "By default an agent step asks before it runs a command, edits a file or reads outside its own folders. The question says what the agent wants, on what, and what each answer allows. Approve once, or for the rest of the step.", img: permissionShot, whole: true, alt: "A permission question: the agent wants to run a command, node --test, with approve, approve for this step and deny", link: "/guide/running#answer-a-permission-question" },
  { color: "var(--flows-agent)", title: "Stop babysitting CI", text: "babysit-ci reads a PR's failing checks, has an agent fix them, and asks \"Push this fix?\" before each push. Three rounds at most, never a force push.", img: babysitShot, alt: "A babysit-ci run waiting at \"Push this fix?\" after the agent proposed a fix", link: "/guide/running#fix-failing-ci-babysit-ci" },
  { color: "var(--flows-cond)", title: "Claude, Copilot or Codex, checked before you start", text: "The Start dialog checks each step's model and the skills the flow relies on, and asks what to run a missing model on.", img: startShot, pos: "left 49%", alt: "The Start dialog noting a missing skill and asking what to run a missing model on", link: "/guide/readiness" },
  { color: "var(--flows-agent)", title: "See how a run went", text: "When a run ends, its scorecard says how it ended, then lists the loops, failed tries, corrections, rejects, time, tokens and models. Click a fact to jump to its step.", img: scorecardShot, alt: "A run's scorecard: Ended at Gave up, with 3 loops, 3 correction prompts and 81.4k tokens, and the details by step", link: "/guide/running#see-how-a-run-went-the-scorecard" },
  { color: "var(--flows-cmd)", title: "The same facts from a terminal", text: "agentflows facts <run> prints what happened in a run, step by step. Add --json to hand it to a script or an agent.", img: factsShot, dark: true, alt: "agentflows facts printing a run's ending, time, tokens, loops, correction prompts and models", link: "/guide/running#from-a-terminal-agentflows-facts" },
  { color: "var(--vp-c-brand-1)", title: "Continue in T3, Claude or Copilot", text: "On macOS, when a run ends, carry its work on in a new conversation in the app you use, from a brief you can read and edit first.", img: continueShot, alt: "The Continue in dialog with T3 Code, Claude and GitHub Copilot, and the brief", link: "/guide/continue" },
  { color: "var(--flows-end)", title: "See where your tokens went", text: "Usage history by day, week or month, split by agent and model, down to each flow and run. A cost no agent reported reads unknown: Flows never guesses a price.", img: usageShot, alt: "The Usage page: a 30-day chart of tokens per day split by claude and copilot, with totals of runs, agent time, tokens and cost", link: "/guide/running#what-each-flow-costs-the-usage-page" },
  { color: "var(--flows-human)", title: "Share a flow with your team", text: "Copy a flow you built into the repo, or export it to one file for a teammate to import. The internal skills it relies on can go with it.", img: shareShot, alt: "The Share flow dialog: the flow copied to the project, and an offer to copy the changelog-style skill into the repo's .claude/skills", link: "/guide/your-repo#share-a-flow" },
  { color: "var(--flows-cmd)", title: "Report a problem, scrubbed", text: "A pre-filled GitHub issue from a run or any page, with paths and secrets scrubbed. You tick what goes in, and nothing is sent until you submit it.", img: reportShot, alt: "The Report a problem dialog with the facts sent with the report, each with a checkbox, and the logs left off", link: "/guide/report" },
];

const also = [
  { text: "Flows per repo", link: "/guide/your-repo" },
  { text: "Run flows from the Copilot app: install the extension", link: "/guide/copilot-app" },
  { text: "The ten built-in flows", link: "/guide/reference#built-in-flows" },
];

// Opens the setup panel (SetupDock.vue), from the hero button and the "Try it" line.
const openSetup = () => window.dispatchEvent(new Event("agentflows:open-setup"));
</script>

<template>
  <div class="landing">
    <header class="hero">
      <h1>Hand an agent the whole job.<br />Step in only when it needs you.</h1>
      <p class="lede">Draw the steps once: agents, tests, your approvals. Flows runs them on Claude, Copilot or Codex, and shows you where every run is.</p>
      <div class="cta">
        <button type="button" class="btn primary" data-setup-opener aria-haspopup="dialog" @click="openSetup">Set up with your agent</button>
        <a class="btn" :href="withBase('/guide/getting-started')">Get started</a>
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
        <p class="note">Needs Node 24 or newer. Or skip the install: <code>npx agentflows-studio@latest serve</code>. With no agent installed yet, <code>serve</code> stops at its machine check; <code>agentflows serve --skip-doctor</code> opens it for the simulator.</p>
        <p class="note">Or let your agent do it: <button type="button" class="link" aria-haspopup="dialog" @click="openSetup">open the setup prompt</button>, or read <a :href="withBase('/guide/getting-started')">every setup step</a>.</p>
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
          <img :src="f.img" :alt="f.alt" :class="{ dark: f.dark, whole: f.whole }" :style="f.pos && { objectPosition: f.pos }" loading="lazy" />
        </a>
      </div>
      <p class="also">
        Also:
        <template v-for="(a, i) in also" :key="a.link"><a :href="withBase(a.link)">{{ a.text }}</a><span v-if="i < also.length - 1"> · </span></template>
      </p>
    </section>
    <SetupDock />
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
.note a, .note .link { color: var(--vp-c-brand-1); font-weight: 600; font-size: inherit; text-decoration: underline; text-underline-offset: 2px; }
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
.also { margin: 16px 0 0; color: var(--vp-c-text-2); font-size: 14px; }
.card img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: left top; border-radius: 8px; border: 1px solid var(--vp-c-divider); }
.card img.dark { object-fit: contain; object-position: center; background: #1d1b2e; }
.card img.whole { object-fit: contain; object-position: center; background: var(--vp-c-bg-soft); }
@media (max-width: 720px) {
  .hero { padding: 40px 0 24px; }
  .graph.wide { display: none; }
  .graph.stacked { display: block; }
  .try, .grid { grid-template-columns: 1fr; }
  section { margin-top: 40px; padding-top: 40px; }
}
</style>
