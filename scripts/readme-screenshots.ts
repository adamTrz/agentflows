// Regenerates docs/img/*-run-{light,dark}.png, the run canvas screenshots in README.md:
// `npm run screenshots:readme` (it builds the web canvas first). Rerun it when the canvas or one of
// the flows shown changes. Needs Chrome: set CHROME to its binary when it is not at the macOS
// default path. pngquant comes through npx.
//
// It simulates each flow in a fresh data folder (agents answer from sims/, commands run in a
// scratch git repo), answers its Human steps, serves the canvas, and screenshots the finished run
// with Chrome over the DevTools protocol. A flow wider than one row is cut into rows stacked top to
// bottom, so the whole flow stays readable in GitHub's ~830px README column.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Shot = { flow: string; input: Record<string, string>; answers: Record<string, string>; rows: number };
const SHOTS: Shot[] = [
  { flow: "implement-chain", input: { ticket: "Strip punctuation in slugify", verify: "true" }, answers: { "approve-plan": "implement", "approve-ship": "approve" }, rows: 2 },
  { flow: "two-axis-review", input: {}, answers: {}, rows: 2 },
];
const PORT = 4791;
const WIDTH = 830; // CSS px of one stacked row: GitHub's README column
const SCALE = 2; // device pixels per CSS px
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = "docs/img";
const PAD = 28; // canvas px kept around the nodes
type Box = { left: number; right: number; top: number; bottom: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), "agentflows-shots-"));
const root = join(tmp, "home");
const project = join(tmp, "demo");
const cli = (args: string[]) => spawn(process.execPath, ["src/cli.ts", ...args, "--root", root], { stdio: ["ignore", "ignore", "inherit"] });

// A repo with one uncommitted change for the flows to read.
execFileSync("sh", ["-c", `mkdir -p ${project} && cd ${project} && git init -q && printf 'export const slugify = (s) => s.toLowerCase();\\n' > slugify.js && git add . && git -c user.name=demo -c user.email=demo@example.com commit -qm init && printf 'export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");\\n' > slugify.js`]);

async function simulate(shot: Shot): Promise<string> {
  const args = ["sim", shot.flow, "--input", `project=${project}`, ...Object.entries(shot.input).flatMap(([k, v]) => ["--input", `${k}=${v}`])];
  const sim = cli(args);
  const done = new Promise((r) => sim.on("exit", r));
  let runId = "";
  let status = "";
  const answered = new Set<string>();
  for (let ended = false; !ended; ) {
    await sleep(500);
    runId ||= (existsSync(join(root, "runs")) ? readdirSync(join(root, "runs")) : []).find((d) => d.startsWith(`sim-${shot.flow}-`) && !d.includes(".")) /* a.b is a subflow run */ ?? "";
    if (!runId || !existsSync(join(root, "runs", runId, "run.json"))) continue;
    const { run } = JSON.parse(readFileSync(join(root, "runs", runId, "run.json"), "utf8"));
    const step = /^question (\S+)/.exec(run.detail ?? "")?.[1];
    if (run.status === "waiting" && step && !answered.has(step)) {
      if (!shot.answers[step]) throw new Error(`${shot.flow}: no answer for ${step}`);
      answered.add(step);
      await new Promise((r) => cli(["answer", runId, step, shot.answers[step]]).on("exit", r));
    }
    status = run.status;
    ended = status !== "running" && status !== "waiting";
  }
  await done;
  // Only a finished run goes in the README.
  if (status !== "completed") throw new Error(`${shot.flow}: run ${runId} ended ${status}, not completed`);
  return runId;
}

// Minimal DevTools protocol client over Node's built-in WebSocket.
// onSpawn gets Chrome's process before the handshake, so the caller can kill it if that fails.
async function chrome(onSpawn: (p: ChildProcess) => void): Promise<{ send: (method: string, params?: object) => Promise<any> }> {
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--hide-scrollbars", `--user-data-dir=${join(tmp, "chrome")}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  onSpawn(proc);
  const wsUrl = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no DevTools port from ${CHROME}`)), 15000);
    // A missing binary rejects instead of crashing past the finally; the timer goes with it.
    proc.on("error", (e) => (clearTimeout(timer), reject(e)));
    let err = "";
    proc.stderr!.on("data", (d) => {
      err += d;
      const url = /ws:\/\/\S+/.exec(err)?.[0];
      if (url) (clearTimeout(timer), resolve(url));
    });
  });
  const targets = await (await fetch(`http://${new URL(wsUrl).host}/json/list`)).json();
  const ws = new WebSocket(targets.find((t: any) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => (ws.addEventListener("open", resolve), ws.addEventListener("error", () => reject(new Error("DevTools WebSocket failed")))));
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && pending.has(msg.id)) (pending.get(msg.id)!(msg.error ? Promise.reject(new Error(msg.error.message)) : msg.result), pending.delete(msg.id));
  });
  const send = (method: string, params = {}) => new Promise<any>((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  return { send };
}

// Canvas only: no top bar, inspector or zoom controls, and every node at zoom 1.
const CANVAS_ONLY = `.topbar, .body.run > :not(.canvas), .react-flow__controls { display: none !important; }
.body.run { grid-template-columns: 1fr !important; height: 100vh; }`;

async function screenshot(send: (m: string, p?: object) => Promise<any>, runId: string, rows: number, scheme: "light" | "dark") {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  // Lay the whole flow out at zoom 1 in a wide window, then find its bounds.
  await send("Emulation.setDeviceMetricsOverride", { width: 3200, height: 1200, deviceScaleFactor: SCALE, mobile: false });
  // serve wrote its API token to the data folder once listening (#130); the page takes it from the link.
  const token = readFileSync(join(root, "server.token"), "utf8").trim();
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/#/run/${runId}?token=${token}` });
  await sleep(2500);
  await send("Runtime.evaluate", { expression: `document.head.insertAdjacentHTML("beforeend", ${JSON.stringify(`<style>${CANVAS_ONLY}</style>`)})` });
  await sleep(1500);
  const { result } = await send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const vp = document.querySelector(".react-flow__viewport");
      vp.style.transform = "translate(40px, 40px) scale(1)";
      const box = (n) => { const b = n.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
      return {
        nodes: [...document.querySelectorAll(".react-flow__node")].map(box),
        bg: getComputedStyle(document.body).backgroundColor,
      };
    })()`,
  });
  await sleep(300);
  const { nodes, bg } = result.value as { nodes: Box[]; bg: string };
  // Cut between node columns, at the gaps nearest to equal widths, so no node is split.
  const left = Math.min(...nodes.map((b) => b.left)), right = Math.max(...nodes.map((b) => b.right));
  const gaps = nodes
    .map((b) => b.right)
    .filter((x) => !nodes.some((b) => b.left < x + 1 && b.right > x + 1))
    .map((x) => x + Math.min(...nodes.filter((b) => b.left > x).map((b) => b.left - x)) / 2)
    .filter((x) => Number.isFinite(x));
  const cuts = [left - PAD, ...Array.from({ length: rows - 1 }, (_, i) => {
    const ideal = left + ((right - left) * (i + 1)) / rows;
    return gaps.reduce((a, b) => (Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a));
  }), right + PAD];
  const strips = cuts.slice(1).map((end, i) => {
    const inStrip = nodes.filter((b) => b.left >= cuts[i] && b.right <= end);
    const top = Math.min(...inStrip.map((b) => b.top)) - PAD, bottom = Math.max(...inStrip.map((b) => b.bottom)) + PAD;
    return { x: cuts[i], y: top, width: end - cuts[i], height: bottom - top };
  });
  // Every row at one scale: as wide as the widest strip.
  const rowW = Math.max(...cuts.slice(1).map((end, i) => end - cuts[i]));
  const images: { data: string; width: number; height: number }[] = [];
  for (const strip of strips) {
    const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: strip.x, y: strip.y, width: strip.width, height: strip.height, scale: 1 } });
    images.push({ data: shot.data, width: Math.round((strip.width * WIDTH) / rowW), height: Math.round((strip.height * WIDTH) / rowW) });
  }
  // Stack the rows in one page and capture it at the README column width.
  // A dashed rule between rows marks where the flow wraps.
  const gap = 1;
  const rule = scheme === "dark" ? "#3d444d" : "#d1d9e0";
  const html = `<body style="margin:0;background:${bg}">${images.map((im, i) => `<img src="data:image/png;base64,${im.data}" style="display:block;width:${im.width}px;height:${im.height}px;${i ? `border-top:${gap}px dashed ${rule}` : ""}">`).join("")}</body>`;
  const height = images.reduce((sum, im) => sum + im.height, 0) + (images.length - 1) * gap;
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height, deviceScaleFactor: SCALE, mobile: false });
  await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(html).toString("base64")}` });
  await sleep(800);
  const out = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: WIDTH, height, scale: 1 } });
  return Buffer.from(out.data, "base64");
}

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
try {
  const runs: [Shot, string][] = [];
  for (const shot of SHOTS) runs.push([shot, await simulate(shot)]);
  server = cli(["serve", "--port", String(PORT)]);
  const { send } = await chrome((p) => (browser = p));
  await sleep(1500);
  await send("Page.enable");
  for (const [shot, runId] of runs)
    for (const scheme of ["light", "dark"] as const) {
      const file = join(OUT, `${shot.flow}-run-${scheme}.png`);
      writeFileSync(file, await screenshot(send, runId, shot.rows, scheme));
      // Quantise to a palette: about a third of the size, no visible change.
      execFileSync("npx", ["-y", "pngquant-bin@9.0.0", "--quality=70-90", "--speed=1", "--force", "--ext=.png", file], { stdio: "ignore" });
      console.log(`wrote ${file}`);
    }
} finally {
  browser?.kill();
  server?.kill();
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true });
}
