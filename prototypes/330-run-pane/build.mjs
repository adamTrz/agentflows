// PROTOTYPE (#330), throwaway: writes run-page-A/B/C.html next to this script. Not product code.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const css = `
:root{--background:#fff;--foreground:#18181b;--muted:#f4f4f5;--muted-foreground:#71717a;--card:#fff;--border:#e4e4e7;--primary:#2563eb;--accent:#f4f4f5;--destructive:#dc2626;--warning:#d97706;--success:#16a34a;--info:#0284c7;--chart-1:#2563eb;--chart-2:#7c3aed;--chart-3:#0d9488;--chart-5:#db2777;--radius:8px;--font-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--font-mono:ui-monospace,"SF Mono",Menlo,monospace}
*{box-sizing:border-box}html,body,#app{height:100%;margin:0;overflow:hidden}
body{background:var(--background);color:var(--foreground);font:13px/1.45 var(--font-sans)}
button{font:inherit;color:inherit;background:var(--muted);border:1px solid var(--border);border-radius:6px;padding:5px 10px;cursor:pointer}
button:hover{border-color:var(--muted-foreground)}
button.primary{background:var(--primary);border-color:var(--primary);color:#fff}
button.ghost{background:transparent;border-color:transparent}button.ghost:hover{background:var(--accent)}
button.small{padding:2px 8px;font-size:12px}
.small{font-size:11.5px}.muted{color:var(--muted-foreground)}.mono,code{font-family:var(--font-mono);font-size:12px}
h2{font-size:15px;margin:0 0 10px}h3{font-size:13px;margin:14px 0 6px}
.topbar{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--border);min-height:46px}
.topbar .title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;max-width:42vw}
.spacer{flex:1}
.editor{display:flex;flex-direction:column;height:100%}
.body{flex:1;display:grid;grid-template-columns:1fr var(--pane,380px);min-height:0}
.canvas{position:relative;background-image:radial-gradient(var(--border) 1px,transparent 1px);background-size:20px 20px;overflow:hidden}
.node{position:absolute;width:150px;background:var(--card);border:1px solid var(--border);border-top:3px solid var(--k);border-radius:8px;padding:6px 8px;font-size:11px;box-shadow:0 1px 2px rgb(0 0 0/.08)}
.node b{display:block}.node .chip{font-size:9.5px;font-weight:600;text-transform:uppercase;color:var(--k)}
.node.run-running{box-shadow:0 0 0 3px color-mix(in srgb,var(--warning) 45%,transparent)}
.inspector{border-left:1px solid var(--border);padding:12px;overflow:auto}
.status{font-size:10.5px;font-weight:600;border-radius:999px;padding:1px 7px;background:var(--muted);color:var(--muted-foreground);white-space:nowrap}
.status-running,.status-waiting{background:color-mix(in srgb,var(--warning) 20%,transparent);color:var(--warning)}
.status-completed{background:color-mix(in srgb,var(--success) 18%,transparent);color:var(--success)}
.result{background:var(--muted);padding:10px 12px;border-radius:6px;margin:6px 0;font-size:13px}
.result p{margin:0 0 6px}.result code{color:var(--primary)}
.outputs{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
.timeline{padding-left:18px;margin:0}.timeline li{margin:2px 0}
.toast{position:fixed;bottom:64px;left:50%;transform:translateX(-50%);background:var(--card);border:1px solid var(--border);border-radius:8px;padding:8px 14px;z-index:60;max-width:calc(100vw - 32px);box-shadow:0 10px 30px rgb(0 0 0/.25);cursor:pointer;transition:opacity .3s}
.ask{border:1px solid color-mix(in srgb,var(--warning) 60%,transparent);background:color-mix(in srgb,var(--warning) 8%,transparent);border-radius:8px;padding:10px;margin:8px 0;display:flex;flex-direction:column;gap:6px}
.ask-buttons{display:flex;flex-wrap:wrap;gap:6px}
a{color:var(--primary);text-decoration:none}
/* the prototype's own switcher */
.proto-bar{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:100;display:flex;gap:6px;align-items:center;background:#18181b;color:#fff;border-radius:999px;padding:6px 10px;font-size:12px;box-shadow:0 6px 20px rgb(0 0 0/.3)}
.proto-bar button{background:#2a2a30;border-color:#3a3a40;color:#fff;border-radius:999px;padding:3px 10px;font-size:12px}
.proto-bar button.on{background:#fff;color:#18181b}
.proto-bar a{color:#9cc0ff}.proto-bar .sep{opacity:.4}
`;

// Realistic sample data, no machine paths.
const data = `
const RUNS = {
  finished: {
    title: "Investigate and decide: acme-app · Add CSV export to the reports page, with a per-column picker and the date range the page already shows",
    flow: "Investigate and decide", status: "completed", source: "simulated run", runId: "sim-investigate-and-decide-mxivl7y0",
    startedAt: "11 Dec, 09:58", endedAt: "11 Dec, 10:41", took: "43 min", ending: "Planned",
    summary: "Decision log and spec written. Three decisions taken, one left open: whether the export runs in the browser or on the server.",
    files: ["decisions.md", "plan.md"],
    produced: [{ name: "plan.md", step: "Write-up", how: "wrote a file" }, { name: "decisions.md", step: "Grill", how: "wrote a file" }],
    handoffs: [
      { app: "Claude", at: "10 Dec, 13:27", thread: null },
      { app: "GitHub Copilot", at: "10 Dec, 13:28", thread: null },
      { app: "T3 Code", at: "11 Dec, 11:52", thread: "thr_8f2c41", note: "Opened T3 Code with the brief drafted in a new conversation; send it there." },
    ],
    steps: [["Investigate","Agent","completed","→ Decisions open · 6 min"],["Grill","Agent","completed","→ All decided · 21 min"],["Your answer","Human","completed","→ Enough, write it up · 2 min"],["Write-up","Agent","completed","→ Written · 9 min"],["Plan ready?","Human","completed","→ Keep plan, stop here · 5 min"]],
  },
  running: {
    title: "Implement chain: acme-app · #418 CSV export",
    flow: "Implement chain", status: "waiting", source: "Flows runner run on claude", runId: "run-implement-chain-mxj0k2ab",
    startedAt: "11 Dec, 11:05", endedAt: null, took: "running for 18 min", ending: null, summary: null, files: [], produced: [], handoffs: [],
    ask: { step: "Approve plan", text: "The plan touches 4 files and adds one dependency (papaparse). Go ahead?", choices: ["Approve", "Revise", "Stop"] },
    steps: [["Plan","Agent","completed","→ Planned · 7 min"],["Approve plan","Human","waiting","waiting for 11 min"]],
  },
};
let state = { run: new URLSearchParams(location.search).get("run") || "finished", narrow: false, toast: null };
const R = () => RUNS[state.run];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const badge = (r) => '<span class="status status-' + r.status + '">' + (r.status === "completed" ? "ended" : r.status === "waiting" ? "needs you" : r.status) + "</span>";
const fileChips = (r) => '<div class="outputs">' + r.files.map((f) => '<button class="small">' + f + "</button>").join("") + "</div>";
function header(r) {
  return '<header class="topbar"><button class="ghost">← Flows</button>' +
    '<span class="title" title="' + esc(r.title) + '">' + esc(r.title) + "</span>" + badge(r) +
    '<span class="muted small">read only · live</span><span class="spacer"></span>' +
    (r.ending ? '<button class="primary">Implement this plan</button><button class="ghost" onclick="handOff()">Continue in…</button><button class="ghost">Run again</button>' : "") +
    '<button class="ghost">Edit flow</button></header>';
}
function canvas(r) {
  const n = (x, y, k, chip, name, cls = "") => '<div class="node ' + cls + '" style="left:' + x + "px;top:" + y + "px;--k:" + k + '"><span class="chip">' + chip + "</span><b>" + name + "</b></div>";
  return r.status === "completed"
    ? n(40, 160, "var(--chart-1)", "Agent", "Investigate") + n(220, 120, "var(--chart-1)", "Agent", "Grill") + n(400, 160, "var(--chart-5)", "Human", "Your answer") + n(580, 120, "var(--chart-1)", "Agent", "Write-up") + n(760, 160, "var(--chart-5)", "Human", "Plan ready?") + n(940, 120, "var(--success)", "End", "Planned")
    : n(60, 160, "var(--chart-1)", "Agent", "Plan") + n(260, 160, "var(--chart-5)", "Human", "Approve plan", "run-running") + n(460, 120, "var(--chart-1)", "Agent", "Build") + n(660, 160, "var(--chart-3)", "Command", "Verify");
}
function stepsList(r) {
  return '<ol class="timeline">' + r.steps.map(([n, k, s, x]) => "<li>" + n + ' <span class="muted small">' + k + '</span> <span class="status status-' + s + '">' + s + '</span> <span class="muted small">' + x + "</span></li>").join("") + "</ol>";
}
function askCard(r) {
  return r.ask ? '<div class="ask"><div style="font-weight:600">' + r.ask.step + "</div><div>" + r.ask.text + '</div><div class="ask-buttons">' + r.ask.choices.map((c, i) => "<button" + (i ? "" : ' class="primary"') + ">" + c + "</button>").join("") + "</div></div>" : "";
}
function handOff() {
  const r = RUNS.finished;
  const now = { app: "Claude", at: "11 Dec, 12:04", thread: null, note: "Opened Claude. The brief is on the clipboard: paste it into the new conversation and send it.", fresh: true };
  r.handoffs = [...r.handoffs.map((h) => ({ ...h, fresh: false })), now];
  state.toast = now.note;
  render();
  clearTimeout(window._t);
  window._t = setTimeout(() => ((state.toast = null), render()), 6000);
}
function render() {
  const r = R();
  const keep = document.querySelector && document.querySelector(".inspector")?.scrollTop;
  document.getElementById("app").innerHTML =
    '<div class="editor" style="--pane:' + (state.narrow ? "300px" : "380px") + '">' + header(r) + (window.strip ? window.strip(r) : "") +
    '<div class="body"><div class="canvas">' + canvas(r) + '</div><div class="inspector">' + pane(r) + "</div></div></div>" +
    (state.toast && window.TOAST !== false ? '<div class="toast" role="status" onclick="state.toast=null;render()">' + esc(state.toast) + "</div>" : "") +
    '<div class="proto-bar"><b>PROTOTYPE ' + VARIANT + "</b><span class=sep>|</span>" +
    ["finished", "running"].map((k) => '<button class="' + (state.run === k ? "on" : "") + '" onclick="state.run=\\'' + k + '\\';render()">' + (k === "finished" ? "Finished, 3 handoffs" : "Running, needs you") + "</button>").join("") +
    '<button class="' + (state.narrow ? "on" : "") + '" onclick="state.narrow=!state.narrow;render()">Narrow pane</button>' +
    '<button onclick="state.run=\\'finished\\';handOff()">Simulate a new handoff</button><span class=sep>|</span>' +
    ["A", "B", "B2", "C"].map((v) => (v === VARIANT ? "<b>" + v + "</b>" : '<a href="run-page-' + v + ".html?run=" + state.run + '">' + v + "</a>")).join(" ") + "</div>";
  if (keep && document.querySelector(".inspector")) document.querySelector(".inspector").scrollTop = keep;
}
`;

const variants = {
  A: {
    label: "Sectioned side pane",
    style: `
.sec{border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin:0 0 10px;background:var(--card)}
.sec>h4{margin:0 0 8px;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted-foreground)}
.facts{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:12px}.facts dt{color:var(--muted-foreground)}.facts dd{margin:0}
.ho{list-style:none;padding:0;margin:0}.ho li{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline;padding:5px 0;border-top:1px solid var(--border)}.ho li:first-child{border-top:0}
.ho .app{font-weight:600}.ho .note{flex-basis:100%;font-size:11.5px;color:var(--muted-foreground)}
.ho li.fresh{background:color-mix(in srgb,var(--primary) 8%,transparent);border-radius:6px;padding:5px 6px}
.pane-title{font-size:14px;font-weight:600;margin:0 0 10px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
`,
    pane: `
function pane(r) {
  const ho = [...r.handoffs].reverse();
  return '<div class="pane-title" title="' + esc(r.title) + '">' + esc(r.title) + "</div>" +
    '<div class="sec"><h4>Status</h4><dl class="facts"><dt>State</dt><dd>' + badge(r) + "</dd>" +
    (r.ending ? "<dt>Ended at</dt><dd><b>" + r.ending + "</b></dd><dt>When</dt><dd>" + r.endedAt + " · took " + r.took + "</dd>" : "<dt>Started</dt><dd>" + r.startedAt + " · " + r.took + "</dd>") +
    '<dt>Run</dt><dd class="muted">' + r.source + ' · <span class="mono">' + r.runId + "</span></dd></dl>" +
    (r.ending ? "" : '<div style="margin-top:8px"><button class="small danger">Cancel run</button></div>') + "</div>" +
    (r.ask ? '<div class="sec"><h4>Needs you</h4>' + askCard(r) + "</div>" : "") +
    (r.summary ? '<div class="sec"><h4>Outcome</h4><div class="result"><p>' + r.summary + "</p></div>" + fileChips(r) + '<button class="small">Open in window</button></div>' : "") +
    (ho.length ? '<div class="sec"><h4>Continued in</h4><ul class="ho">' + ho.map((h, i) => '<li class="' + (h.fresh ? "fresh" : "") + '"><span class="app">' + h.app + '</span><span class="muted small">' + h.at + "</span>" + (h.thread ? '<span class="mono small muted">thread ' + h.thread + "</span>" : "") + (i === 0 && h.note ? '<span class="note">' + h.note + "</span>" : "") + "</li>").join("") + "</ul></div>" : "") +
    '<div class="sec"><h4>Produced by this run</h4>' + (r.produced.length ? '<ul class="small" style="margin:0;padding-left:16px">' + r.produced.map((p) => "<li><a href=#>" + p.name + '</a> <span class="muted">' + p.step + ", " + p.how + "</span></li>").join("") + "</ul>" : '<p class="muted small" style="margin:0">Nothing yet.</p>') + "</div>" +
    '<div class="sec"><h4>Steps</h4>' + stepsList(r) + "</div>";
}
`,
    tradeoffs: "",
  },
  B: {
    label: "Summary card + one timeline",
    style: `
.hero{border-radius:10px;padding:14px;margin:0 0 14px;border:1px solid color-mix(in srgb,var(--tone) 40%,transparent);background:color-mix(in srgb,var(--tone) 8%,transparent)}
.hero .kicker{font-size:11px;font-weight:600;color:var(--tone);text-transform:uppercase;letter-spacing:.05em}
.hero .big{font-size:18px;font-weight:700;margin:2px 0 4px}
.hero .meta{font-size:11.5px;color:var(--muted-foreground)}
.hero p{margin:10px 0 8px}
.hero .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tl{list-style:none;margin:0;padding:0 0 0 14px;border-left:2px solid var(--border)}
.tl li{position:relative;padding:0 0 12px 10px}
.tl li::before{content:"";position:absolute;left:-21px;top:4px;width:10px;height:10px;border-radius:50%;background:var(--dot,var(--muted-foreground));border:2px solid var(--background)}
.tl .when{font-size:11px;color:var(--muted-foreground)}
.tl .what{font-weight:500}
.tl li.handoff{--dot:var(--primary)}.tl li.end{--dot:var(--success)}.tl li.wait{--dot:var(--warning)}
.tl li.fresh .what::after{content:" new";font-size:10px;color:var(--primary);font-weight:700}
.tl .note{font-size:11.5px;color:var(--muted-foreground)}
`,
    pane: `
function pane(r) {
  const tone = r.ending ? "var(--success)" : "var(--warning)";
  const events = [];
  if (r.ending) {
    [...r.handoffs].reverse().forEach((h, i) => events.push('<li class="handoff ' + (h.fresh ? "fresh" : "") + '"><div class="what">Continued in ' + h.app + '</div><div class="when">' + h.at + (h.thread ? " · thread " + h.thread : "") + "</div>" + (i === 0 && h.note ? '<div class="note">' + h.note + "</div>" : "") + "</li>"));
    events.push('<li class="end"><div class="what">Ended at “' + r.ending + '”</div><div class="when">' + r.endedAt + "</div></li>");
  }
  [...r.steps].reverse().forEach(([n, k, s, x]) => events.push('<li class="' + (s === "waiting" ? "wait" : "") + '"><div class="what">' + n + ' <span class="muted small">' + k + '</span></div><div class="when">' + x + "</div></li>"));
  events.push('<li><div class="what">Started</div><div class="when">' + r.startedAt + " · " + r.source + "</div></li>");
  return '<div class="hero" style="--tone:' + tone + '">' +
    '<div class="kicker">' + (r.ending ? "Ended" : "Needs you") + " · " + r.took + "</div>" +
    '<div class="big">' + (r.ending ? r.ending : r.ask.step) + "</div>" +
    '<div class="meta" title="' + esc(r.title) + '">' + esc(r.flow) + ' · <span class="mono">' + r.runId + "</span></div>" +
    (r.summary ? "<p>" + r.summary + '</p><div class="row">' + r.files.map((f) => '<button class="small">' + f + "</button>").join("") + '<button class="small">Open in window</button></div>' : askCard(r).replace('class="ask"', 'class="ask" style="background:var(--card)"')) +
    "</div>" +
    "<h3>Produced by this run</h3>" + (r.produced.length ? '<div class="outputs">' + r.produced.map((p) => '<a href=# class="small" style="border:1px solid var(--border);border-radius:6px;padding:2px 8px">' + p.name + "</a>").join("") + "</div>" : '<p class="muted small">Nothing yet.</p>') +
    "<h3>History</h3><p class=\\"muted small\\" style=\\"margin-top:-4px\\">Newest first: handoffs, the ending and each step.</p><ol class=\\"tl\\">" + events.join("") + "</ol>";
}
`,
  },
  B2: {
    label: "Summary card + expandable timeline",
    style: `
.hero{border-radius:10px;padding:14px;margin:0 0 14px;border:1px solid color-mix(in srgb,var(--tone) 40%,transparent);background:color-mix(in srgb,var(--tone) 8%,transparent)}
.hero .kicker{font-size:11px;font-weight:600;color:var(--tone);text-transform:uppercase;letter-spacing:.05em}
.hero .big{font-size:18px;font-weight:700;margin:2px 0 4px}
.hero .meta{font-size:11.5px;color:var(--muted-foreground)}
.hero p{margin:10px 0 8px}
.hero .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tl-head{display:flex;align-items:baseline;gap:8px;margin:14px 0 6px}.tl-head h3{margin:0}.tl-head .spacer{flex:1}
.tl-head button{background:none;border:0;color:var(--primary);padding:0;font-size:11.5px}
.tl{list-style:none;margin:0;padding:0 0 0 14px;border-left:2px solid var(--border)}
.tl li{position:relative;padding:0 0 4px 6px}
.tl li::before{content:"";position:absolute;left:-21px;top:9px;width:10px;height:10px;border-radius:50%;background:var(--dot,var(--muted-foreground));border:2px solid var(--background)}
.tl li.handoff{--dot:var(--primary)}.tl li.end{--dot:var(--success)}.tl li.wait{--dot:var(--warning)}.tl li.failed{--dot:var(--destructive)}
.tl .row{display:flex;align-items:baseline;gap:6px;width:100%;text-align:left;background:none;border:0;border-radius:6px;padding:4px 6px}
.tl .row:hover{background:var(--accent)}
.tl .chev{display:inline-block;width:10px;color:var(--muted-foreground);transition:transform .15s;font-size:10px}
.tl li.open .chev{transform:rotate(90deg)}
.tl .what{font-weight:500}.tl .when{margin-left:auto;font-size:11px;color:var(--muted-foreground);white-space:nowrap}
.tl .sub{font-size:11px;color:var(--muted-foreground);padding:0 6px 0 22px;margin-top:-2px}
.tl .more{margin:4px 0 8px 22px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:12px}
.tl .more dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:0 0 6px}.tl .more dt{color:var(--muted-foreground)}.tl .more dd{margin:0}
.tl .more .result{font-size:12px;max-height:140px;overflow:auto}
.runs-list{margin:6px 0;border:1px solid var(--border);border-radius:6px}.runs-title{font-size:11px;color:var(--muted-foreground);padding:4px 8px;border-bottom:1px solid var(--border)}
.run-row .row{padding:3px 8px}.run-row.open .chev{transform:rotate(90deg)}.run-body{padding:2px 8px 6px 26px;font-size:12px}
.tl .more .btns{display:flex;gap:6px;flex-wrap:wrap}
.tl li.flash .row{background:color-mix(in srgb,var(--primary) 12%,transparent)}
.tl li.fresh .what::after{content:" new";font-size:10px;color:var(--primary);font-weight:700}
.note{font-size:11.5px;color:var(--muted-foreground)}
.node{cursor:pointer}.node:hover{outline:2px solid var(--primary)}
`,
    pane: `
// Step details as a step's record holds them (result, exit, timing, model, thread).
const MORE = {
  "Investigate": { dl: [["Exit","Decisions open"],["Started","09:58 · took 6 min"],["Model","Fable 5.2 on claude"],["Thread","thr_19ab03"]], result: "Read the reports page and the export ticket. Four decisions are open: which columns, browser or server export, date range, file name.", btns: ["Open in window","Transcript"] },
  "Grill": { dl: [["Exit","All decided"],["Started","10:04 · took 21 min"],["Model","Fable 5.2 on claude"]], result: "Decided: a per-column picker; the page's own date range; file name reports-<from>-<to>.csv. Open: browser or server export.", runs: [["Run 1","10:04 · 6 min","→ Question","Asked: which columns go in the file? Recommended a per-column picker."],["Run 2","10:12 · 8 min","→ Question","Asked: which date range? Recommended the page's own range."],["Run 3","10:22 · 7 min","→ All decided","Wrote decisions.md with 3 decisions and 1 open question."]], btns: ["Open in window","Transcript"] },
  "Your answer": { dl: [["Asked","What should the export do when the range holds over 50k rows?"],["Answer","Enough, write it up"],["Answered","10:27, 2 min after it was asked"]] },
  "Write-up": { dl: [["Exit","Written"],["Started","10:29 · took 9 min"],["Wrote","decisions.md, plan.md"]], result: "Decision log and spec written.", btns: ["Open in window","decisions.md","plan.md","Transcript"] },
  "Plan ready?": { dl: [["Asked","Plan ready?"],["Answer","Keep plan, stop here"],["Answered","10:41"]] },
  "Plan": { dl: [["Exit","Planned"],["Started","11:05 · took 7 min"],["Model","Fable 5.2 on claude"]], result: "Plan: add an Export button to ReportsToolbar, a csv() helper with papaparse, and two tests.", btns: ["Open in window","Transcript"] },
  "Approve plan": { dl: [["Asked","11:12, waiting for 11 min"]], ask: true },
};
const opened = new Set();
let flash = null, seeded = null;
function seed(r) {
  if (seeded === state.run) return;
  seeded = state.run; opened.clear();
  // Open by default: the newest handoff on a finished run, the step that waits on you on a running one.
  opened.add(r.ending ? "h" + (r.handoffs.length - 1) : "s:" + r.steps.find((s) => s[2] === "waiting")[0]);
}
function item(key, cls, what, when, sub, more) {
  const isOpen = opened.has(key);
  return '<li class="' + cls + (isOpen ? " open" : "") + (flash === key ? " flash" : "") + '" id="' + key + '">' +
    '<button class="row" onclick="toggle(\\'' + key + '\\')"><span class="chev">▶</span><span class="what">' + what + '</span><span class="when">' + when + "</span></button>" +
    (sub && !(isOpen && cls.includes("handoff")) ? '<div class="sub">' + sub + "</div>" : "") + (isOpen ? '<div class="more">' + more + "</div>" : "") + "</li>";
}
function toggle(k) { opened.has(k) ? opened.delete(k) : opened.add(k); render(); }
function setAll(open, keys) { opened.clear(); if (open) keys.forEach((k) => opened.add(k)); render(); }
function details(m) {
  return (m.dl ? "<dl>" + m.dl.map(([k, v]) => "<dt>" + k + "</dt><dd>" + v + "</dd>").join("") + "</dl>" : "") +
    (m.result ? '<div class="result">' + m.result + "</div>" : "") +
    (m.runs ? '<div class="runs-list"><div class="runs-title">Ran ' + m.runs.length + ' times · newest last</div>' + m.runs.map(([n, when, exit, text], i) => { const k = "run:" + i; const o = opened.has(k); return '<div class="run-row' + (o ? " open" : "") + '"><button class="row" onclick="toggle(\\'' + k + '\\')"><span class="chev">▶</span><span>' + n + ' <span class="muted small">' + exit + '</span></span><span class="when">' + when + "</span></button>" + (o ? '<div class="run-body">' + text + ' <button class="small">Transcript</button></div>' : "") + "</div>"; }).join("") + "</div>" : "") +
    (m.ask ? askCard(R()) : "") +
    (m.btns ? '<div class="btns">' + m.btns.map((b) => '<button class="small">' + b + "</button>").join("") + "</div>" : "");
}
function pane(r) {
  seed(r);
  const tone = r.ending ? "var(--success)" : "var(--warning)";
  const ev = [];
  if (r.ending) {
    [...r.handoffs].map((h, i) => [h, i]).reverse().forEach(([h, i]) => ev.push(["h" + i, item("h" + i, "handoff" + (h.fresh ? " fresh" : ""), "Continued in " + h.app, h.at, i === r.handoffs.length - 1 && h.note ? h.note : "",
      "<dl><dt>App</dt><dd>" + h.app + "</dd><dt>When</dt><dd>" + h.at + "</dd><dt>Thread</dt><dd>" + (h.thread ? '<span class="mono">' + h.thread + "</span>" : '<span class="muted">the app reported none</span>') + '</dd><dt>Brief</dt><dd class="muted">only its fingerprint is kept (sha256 3f9a…c21)</dd></dl>' +
      (h.note ? '<div class="note">' + h.note + "</div>" : '<div class="note">The message shown at the time is not kept.</div>'))]));
    ev.push(["end", item("end", "end", "Ended at “" + r.ending + "”", r.endedAt, "", '<div class="result">' + r.summary + '</div><div class="btns">' + r.files.map((f) => '<button class="small">' + f + "</button>").join("") + '<button class="small">Open in window</button></div>')]);
  }
  [...r.steps].reverse().forEach(([n, k, s, x]) => ev.push(["s:" + n, item("s:" + n, s === "waiting" ? "wait" : "", n + ' <span class="muted small">' + k + "</span>", x.replace(/^.*· /, ""), x.includes("→") ? x.replace(/ ·.*$/, "") : "", details(MORE[n] || {}))]));
  ev.push(["start", item("start", "", "Started", r.startedAt, r.source, "<dl><dt>Run</dt><dd class=mono>" + r.runId + "</dd><dt>project</dt><dd class=mono>acme-app</dd><dt>problem</dt><dd>" + (r.ending ? "Add CSV export to the reports page" : "#418 CSV export") + '</dd></dl><div class="btns"><button class="small">Run again</button></div>')]);
  const keys = ev.map(([k]) => k);
  return '<div class="hero" style="--tone:' + tone + '">' +
    '<div class="kicker">' + (r.ending ? "Ended" : "Needs you") + " · " + r.took + "</div>" +
    '<div class="big">' + (r.ending ? r.ending : r.ask.step) + "</div>" +
    '<div class="meta" title="' + esc(r.title) + '">' + esc(r.flow) + ' · <span class="mono">' + r.runId + "</span></div>" +
    (r.summary ? "<p>" + r.summary + '</p><div class="row">' + r.files.map((f) => '<button class="small">' + f + "</button>").join("") + '<button class="small">Open in window</button></div>' : askCard(r).replace('class="ask"', 'class="ask" style="background:var(--card)"')) +
    "</div>" +
    "<h3>Produced by this run</h3>" + (r.produced.length ? '<div class="outputs">' + r.produced.map((p) => '<a href=# class="small" style="border:1px solid var(--border);border-radius:6px;padding:2px 8px">' + p.name + "</a>").join("") + "</div>" : '<p class="muted small">Nothing yet.</p>') +
    '<div class="tl-head"><h3>History</h3><span class="muted small">newest first · click a step on the canvas to open it here</span><span class="spacer"></span>' +
    "<button onclick='setAll(true," + JSON.stringify(keys).replace(/'/g, "") + ")'>Expand all</button><button onclick='setAll(false,[])'>Collapse all</button></div>" +
    '<ol class="tl">' + ev.map(([, h]) => h).join("") + "</ol>";
}
// A click on a canvas node opens that step's item instead of swapping the whole pane.
if (document.addEventListener) document.addEventListener("click", (e) => {
  const n = e.target.closest && e.target.closest(".node");
  if (!n) return;
  const key = "s:" + n.querySelector("b").textContent;
  if (!R().steps.some((s) => "s:" + s[0] === key)) return;
  opened.add(key); flash = key; render();
  const pane = document.querySelector(".inspector"), el = document.getElementById(key);
  if (pane && el) pane.scrollTo({ top: el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - pane.clientHeight / 3, behavior: "smooth" });
  setTimeout(() => { flash = null; render(); }, 1200);
});
`,
  },
  C: {
    label: "Slim status strip + detail pane",
    style: `
.strip{display:flex;flex-wrap:wrap;align-items:center;gap:0;border-bottom:1px solid var(--border);background:var(--muted);font-size:12px}
.strip .cell{padding:6px 14px;border-right:1px solid var(--border);white-space:nowrap}
.strip .cell .k{color:var(--muted-foreground);font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;margin-right:6px}
.strip .ho-chip{background:color-mix(in srgb,var(--primary) 14%,transparent);color:var(--primary);border:0;border-radius:999px;padding:1px 8px;font-size:11.5px}
.tabs{display:flex;gap:2px;margin:-12px -12px 12px;border-bottom:1px solid var(--border);padding:0 8px}
.tabs button{border:0;background:none;border-bottom:2px solid transparent;border-radius:0;padding:8px 10px;color:var(--muted-foreground)}
.tabs button.on{color:var(--foreground);border-bottom-color:var(--primary)}
.ho-table{width:100%;border-collapse:collapse;font-size:12px}.ho-table td{padding:5px 4px;border-bottom:1px solid var(--border);vertical-align:top}
.ho-table tr.fresh td{background:color-mix(in srgb,var(--primary) 8%,transparent)}
`,
    pane: `
window.TOAST = true;
let tab = "outcome";
window.strip = function (r) {
  const last = r.handoffs[r.handoffs.length - 1];
  return '<div class="strip">' +
    '<div class="cell"><span class="k">State</span>' + badge(r) + "</div>" +
    (r.ending ? '<div class="cell"><span class="k">Ended at</span><b>' + r.ending + "</b></div>" : '<div class="cell"><span class="k">Waiting on</span><b>' + r.ask.step + "</b></div>") +
    '<div class="cell"><span class="k">' + (r.ending ? "Ended" : "Started") + "</span>" + (r.endedAt || r.startedAt) + ' <span class="muted">(' + r.took + ")</span></div>" +
    (last ? '<div class="cell"><span class="k">Continued in</span>' + last.app + ' <span class="muted">' + last.at + '</span> <button class="ho-chip" onclick="tab=\\'handoffs\\';render()">' + r.handoffs.length + " handoffs</button></div>" : "") +
    '<div class="cell muted" style="border:0">' + r.source + ' · <span class="mono">' + r.runId + "</span></div></div>";
};
function pane(r) {
  const tabs = r.ending ? [["outcome", "Outcome"], ["handoffs", "Continued in (" + r.handoffs.length + ")"], ["steps", "Steps"]] : [["outcome", "Needs you"], ["steps", "Steps"]];
  if (!tabs.some(([k]) => k === tab)) tab = "outcome";
  let body = "";
  if (tab === "outcome") body = r.ending
    ? "<h2>Ended at “" + r.ending + '”</h2><div class="result"><p>' + r.summary + "</p></div>" + fileChips(r) + '<button class="small">Open in window</button><h3>Produced by this run</h3><ul class="small" style="padding-left:16px">' + r.produced.map((p) => "<li><a href=#>" + p.name + '</a> <span class="muted">' + p.step + ", " + p.how + "</span></li>").join("") + "</ul>"
    : askCard(r) + '<h3>Produced by this run</h3><p class="muted small">Nothing yet.</p><button class="small danger">Cancel run</button>';
  if (tab === "handoffs") body = '<table class="ho-table"><tbody>' + [...r.handoffs].reverse().map((h, i) => '<tr class="' + (h.fresh ? "fresh" : "") + '"><td><b>' + h.app + '</b></td><td class="muted">' + h.at + "</td><td class=\\"mono muted\\">" + (h.thread || "") + "</td></tr>" + (i === 0 && h.note ? '<tr><td colspan=3 class="small muted">' + h.note + "</td></tr>" : "")).join("") + '</tbody></table><p class="muted small">Newest first.</p>';
  if (tab === "steps") body = stepsList(r);
  return '<div class="tabs">' + tabs.map(([k, l]) => '<button class="' + (tab === k ? "on" : "") + '" onclick="tab=\\'' + k + '\\';render()">' + l + "</button>").join("") + "</div>" + body;
}
`,
  },
};

for (const [v, x] of Object.entries(variants)) {
  const html = `<!DOCTYPE html>
<!-- PROTOTYPE for #330, throwaway: variant ${v}, "${x.label}". Sample data only. Use the bar at the bottom to switch run state and variant. -->
<html><head><meta charset="utf-8"><title>PROTOTYPE ${v}: ${x.label}</title><style>${css}${x.style}</style></head>
<body><div id="app"></div><script>const VARIANT = "${v}";${data}${x.pane}
render();</script></body></html>`;
  writeFileSync(join(here, `run-page-${v}.html`), html);
}
console.log("wrote", Object.keys(variants).map((v) => join(here, `run-page-${v}.html`)).join("\n"));
