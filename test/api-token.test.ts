// The API token, the request-body cap and the event-stream cap (#130).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import { MAX_BODY, startServer, writeNotice, type ServerOptions } from "../src/server/server.ts";
import { runLink, sameToken, tokenFile } from "../src/server/token.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const repo = new URL("..", import.meta.url).pathname;

async function serve(t: test.TestContext, opts: Partial<ServerOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flows-token-"));
  const runs = memoryRuns("sim", [memoryRun({ runId: "sim-a" })]).adapter;
  const server = startServer({ home: openHome(dir), port: 0, workflowsDir: null, t3Cli: null, runAdapters: [runs], notify: () => {}, ...opts });
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  return { dir, port, base: `http://127.0.0.1:${port}`, token: readFileSync(tokenFile(dir), "utf8").trim() };
}

test("serve writes a new token at 0600 on every start, to the data folder", async (t) => {
  const first = await serve(t);
  assert.equal(statSync(tokenFile(first.dir)).mode & 0o777, 0o600);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  const dir = first.dir;
  const again = startServer({ home: openHome(dir), port: 0, workflowsDir: null, t3Cli: null, runAdapters: [], notify: () => {} });
  await once(again, "listening");
  t.after(() => again.close());
  const second = readFileSync(tokenFile(dir), "utf8").trim();
  assert.notEqual(second, first.token);
  assert.equal(statSync(tokenFile(dir)).mode & 0o777, 0o600);
});

test("/api/* is refused without the token or with a wrong one, and answered with it", async (t) => {
  const { base, token, dir } = await serve(t);
  const status = async (path: string, init: RequestInit = {}) => (await fetch(base + path, init)).status;
  const missing = await fetch(base + "/api/settings");
  assert.equal(missing.status, 401);
  const body = (await missing.json()) as { error: string; auth: string };
  assert.equal(body.auth, "token");
  assert.match(body.error, /^Flows needs its API token: open the link agentflows serve printed/);
  assert.ok(body.error.includes(tokenFile(dir)), "says where the CLI reads it");
  assert.equal(await status("/api/settings", { headers: { authorization: `Bearer ${token}x` } }), 401);
  assert.equal(await status("/api/settings", { headers: { authorization: token } }), 401, "not a Bearer header");
  assert.equal(await status("/api/settings", { headers: { authorization: `Bearer ${token}` } }), 200);
  // Only the event stream and output files take it as ?token=, since the page cannot send them a header.
  assert.equal(await status(`/api/settings?token=${token}`), 401);
  assert.equal(await status(`/api/file?path=/nope.png&token=${token}`), 404);
  // A real output file (the temp folder is one of serve's roots), so the query token is shown to be accepted, not just required.
  const png = join(mkdtempSync(join(tmpdir(), "flows-token-out-")), "shot.png");
  writeFileSync(png, "not really a png");
  const shown = await fetch(`${base}/api/file?path=${encodeURIComponent(png)}&token=${token}`);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.equal(await shown.text(), "not really a png");
  assert.equal(await status(`/api/file?path=${encodeURIComponent(png)}`), 401);
  assert.equal(await status("/api/file?path=/nope.png"), 401);
  const change = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
  assert.equal(await status(`/api/runs/sim-a/cancel?token=${token}`, change), 401);
  // The page itself needs no token: it has none to give away.
  assert.notEqual(await status("/"), 401);
  // The foreign-request checks still come first. fetch cannot set Host, so this goes through node:http.
  const foreign = await new Promise<number>((done) => request(`${base}/api/settings`, { headers: { host: "evil.example", authorization: `Bearer ${token}` } }, (r) => (r.resume(), done(r.statusCode!))).end());
  assert.equal(foreign, 403);
});

test("the token check compares in constant time over equal-length digests", () => {
  assert.equal(sameToken("abc", "abc"), true);
  assert.equal(sameToken("abc", "abd"), false);
  assert.equal(sameToken("", "abc"), false);
  assert.equal(sameToken("abc".repeat(100), "abc"), false);
});

test("a body over the limit is cut off while it streams in, not after it is read", async (t) => {
  const { port, token } = await serve(t);
  // A raw socket, so the answer can be read even when the server closes the connection mid-upload.
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.on("error", () => {});
  let received = "";
  socket.on("data", (d) => (received += d));
  // once() rejects on "error", and a write after the server hangs up fails with EPIPE; only the close matters here.
  const closed = new Promise((r) => socket.on("close", r));
  socket.write(`PUT /api/flows/x?to=personal HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncontent-type: application/json\r\nauthorization: Bearer ${token}\r\ntransfer-encoding: chunked\r\n\r\n`);
  const chunk = Buffer.alloc(256 * 1024, "a");
  let sent = 0;
  // Keeps sending until the server answers or hangs up; 40 MB would be the whole upload.
  while (!received && !socket.destroyed && sent < 40 * 1024 * 1024) {
    // All three parts every time: `a && b && c` would skip the chunk's closing CRLF when write() asks to wait, and the
    // server would drop the connection over the broken framing, not the size.
    socket.write(`${chunk.length.toString(16)}\r\n`);
    socket.write(chunk);
    const more = socket.write("\r\n");
    sent += chunk.length;
    if (!more) await Promise.race([new Promise((r) => socket.once("drain", r)), closed]);
    await new Promise((r) => setImmediate(r));
  }
  await Promise.race([closed, new Promise((r) => setTimeout(r, 2000))]);
  socket.destroy();
  assert.match(received, /^HTTP\/1\.1 413 /);
  assert.match(received, /over 2 MB/);
  assert.ok(sent < 20 * 1024 * 1024, `the server answered after ${sent} bytes, long after its ${MAX_BODY} limit`);
});

test("a body that says it is over the limit is refused before any of it is read", async (t) => {
  const { base, token } = await serve(t);
  const res = await new Promise<number>((done) => {
    const req = request(`${base}/api/flows/x?to=personal`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "content-length": String(MAX_BODY + 1) } }, (r) => done(r.statusCode!));
    req.on("error", () => {});
    req.write("{");
  });
  assert.equal(res, 413);
});

test("a 413 that leaves nothing unread keeps the keep-alive connection for the next request", async (t) => {
  const { port, token } = await serve(t);
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  let received = "";
  socket.on("data", (d) => (received += d));
  // Refused on its Content-Length, then the whole body is sent anyway, then a second request on the same connection.
  socket.write(`PUT /api/flows/x?to=personal HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncontent-type: application/json\r\nauthorization: Bearer ${token}\r\ncontent-length: ${MAX_BODY + 1}\r\n\r\n`);
  socket.write(Buffer.alloc(MAX_BODY + 1, "a"));
  socket.write(`GET /api/settings HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\nauthorization: Bearer ${token}\r\n\r\n`);
  for (let i = 0; i < 100 && !/HTTP\/1\.1 200 /.test(received) && !socket.destroyed; i++) await new Promise((r) => setTimeout(r, 20));
  socket.destroy();
  assert.match(received, /^HTTP\/1\.1 413 /);
  assert.match(received, /HTTP\/1\.1 200 [\s\S]*"workflowsDir"/, "the second answer came on the same connection");
});

test("run event streams are capped, and a closed one frees its place", async (t) => {
  const { base, token } = await serve(t, { maxStreams: 2 });
  const open = async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/runs/sim-a/events?token=${token}`, { signal: ctrl.signal });
    return { res, close: () => ctrl.abort() };
  };
  const a = await open();
  const b = await open();
  assert.deepEqual([a.res.status, b.res.status], [200, 200]);
  const c = await open();
  assert.equal(c.res.status, 429);
  assert.match(((await c.res.json()) as { error: string }).error, /already has 2 run views open/);
  a.close();
  let d = await open();
  for (let i = 0; i < 50 && d.res.status === 429; i++) {
    await new Promise((r) => setTimeout(r, 20));
    d = await open();
  }
  assert.equal(d.res.status, 200);
  b.close();
  d.close();
});

const cli = (args: string[]) =>
  new Promise<{ code: number; out: string }>((done) =>
    execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr })),
  );

test("the CLI reads the token from the data folder, and says what to pass when it has none or the wrong one", async (t) => {
  const { dir, port } = await serve(t);
  const ok = await cli(["wait", "nope", "--port", String(port), "--root", dir]);
  assert.match(ok.out, /^No run nope on http:\/\/127\.0\.0\.1:\d+\/api\/runs$/m, "got past the token");
  const empty = mkdtempSync(join(tmpdir(), "flows-token-none-"));
  const none = await cli(["wait", "nope", "--port", String(port), "--root", empty]);
  assert.equal(none.code, 1);
  assert.ok(none.out.includes(`No API token at ${tokenFile(empty)}. Start agentflows serve first`), none.out);
  const { dir: other } = await serve(t);
  const wrong = await cli(["install", "x", "--port", String(port), "--root", other]);
  assert.equal(wrong.code, 1);
  assert.ok(wrong.out.includes(`refused the token in ${tokenFile(other)}. Either it serves another data folder`), wrong.out);
});

test("a notification's link opens the run on serve's host with the token, which the page takes from the fragment", () => {
  const link = runLink(4321, "T0k-en_", "t3:run/1");
  assert.equal(link, "http://127.0.0.1:4321/#/run/t3%3Arun%2F1?token=T0k-en_");
  // The same pattern web/src/api.ts reads the token with.
  const hash = new URL(link).hash;
  assert.equal(/(^#|[?&])token=([A-Za-z0-9_-]+)&?/.exec(hash)?.[2], "T0k-en_");
});

test("the notifier's pending.txt holds the token link and is written at 0600, even over a looser old file", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-notice-"));
  const file = join(dir, "pending.txt");
  writeFileSync(file, "old\n", { mode: 0o644 });
  const link = runLink(4321, "secret", "sim-a");
  writeNotice(dir, "Plan  needs you", "Approve\nthe plan", link);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(file, "utf8").split("\n"), ["Plan needs you", "Approve the plan", link]);
});
