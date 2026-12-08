// A minimal Chrome DevTools protocol client over Node's built-in WebSocket, for the screenshot scripts
// (readme-screenshots.ts, docs-capture.ts). Needs Chrome: set CHROME to its binary when it is not at the macOS default path.
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";

export const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export type Send = (method: string, params?: object) => Promise<any>;

/** Starts headless Chrome with its profile in `dir`. onSpawn gets the process before the handshake, so the caller can kill it if that fails. */
export async function chrome(dir: string, onSpawn: (p: ChildProcess) => void): Promise<{ send: Send }> {
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--hide-scrollbars", `--user-data-dir=${join(dir, "chrome")}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  onSpawn(proc);
  const wsUrl = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no DevTools port from ${CHROME}`)), 15000);
    // A missing binary rejects instead of crashing past the caller's finally; the timer goes with it.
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
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    const p = msg.id && pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  });
  const send: Send = (method, params = {}) => new Promise((resolve, reject) => (pending.set(++id, { resolve, reject }), ws.send(JSON.stringify({ id, method, params }))));
  return { send };
}
