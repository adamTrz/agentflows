import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome } from "../src/home.ts";
import { PAGE_CSP, startServer } from "../src/server/server.ts";
import { markdown } from "../web/src/markdown.ts";

const render = (text: string) => markdown.parse(text, { async: false });

test("the page and its rebuilding stand-in carry the CSP", async (t) => {
  let finish = () => {};
  const rebuildWeb = () => new Promise<void>((r) => (finish = r));
  const server = startServer({ home: openHome(mkdtempSync(join(tmpdir(), "t3f-csp-home-"))), port: 0, workflowsDir: null, t3Cli: null, runAdapters: [], notify: () => {}, rebuildWeb });
  t.after(() => server.close());
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal(PAGE_CSP, "default-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
  const during = await fetch(base + "/");
  assert.equal(during.status, 503);
  assert.equal(during.headers.get("content-security-policy"), PAGE_CSP);

  finish();
  await new Promise((r) => setImmediate(r));
  // CI runs the tests before build:web, so this may be the "run build:web first" page; both are HTML.
  for (const path of ["/", "/index.html", "/run/some-run"]) {
    const res = await fetch(base + path);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8", path);
    assert.equal(res.headers.get("content-security-policy"), PAGE_CSP, path);
  }
});

test("a remote image in agent markdown renders as a link, not an <img>", () => {
  const html = render("Look: ![chart](https://x.example/p?d=secret) and ![](http://y.example/a.png)");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="https:\/\/x\.example\/p\?d=secret">chart<\/a>/);
  assert.match(html, /<a href="http:\/\/y\.example\/a\.png">http:\/\/y\.example\/a\.png<\/a>/);
});

test("a remote image's alt text and address cannot break out of the link", () => {
  const html = render('![<b>x</b>](https://x.example/"onmouseover="alert(1))');
  assert.doesNotMatch(html, /<b>|<img|" onmouseover|"onmouseover="/);
});

test("a local output image still renders as an <img> from the file route", () => {
  const html = render("![shot](/tmp/agent/shot.png)");
  assert.match(html, /<img src="\/api\/file\?path=%2Ftmp%2Fagent%2Fshot\.png" alt="shot"/);
});

test("a link or image with any other scheme gets no live href", () => {
  for (const md of [
    "[x](javascript:alert(1))",
    "![x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "![x](data:text/html,<script>alert(1)</script>)",
    "[x](vbscript:msgbox)",
    "[x](java&#115;cript:alert(1))",
    "<javascript:alert(1)>",
    "[r]: javascript:alert(1)\n\n[x][r] ![x][r]",
  ]) {
    // Every href/src is "#" or the file route.
    assert.doesNotMatch(render(md), /(?:href|src)="(?!#"|\/api\/file\?path=)/i, md);
  }
});

test("a scheme that names an output file still only reaches the file route", () => {
  const html = render("![x](javascript:fetch('/tmp/agent/a.png'))");
  assert.match(html, /<img src="\/api\/file\?path=%2Ftmp%2Fagent%2Fa\.png" alt="x">/);
});

test("web, mail and output-file links keep working", () => {
  assert.match(render("[a](https://x.example/p)"), /<a href="https:\/\/x\.example\/p">a<\/a>/);
  assert.match(render("[a](mailto:me@x.example)"), /<a href="mailto:me@x\.example">a<\/a>/);
  assert.match(render("[a](file:///tmp/agent/r.md)"), /<a href="\/api\/file\?path=%2Ftmp%2Fagent%2Fr\.md">a<\/a>/);
});

test("a local output image's alt and title are escaped by our renderer", () => {
  const html = render('![<b>"x"</b>](/tmp/agent/shot.png "t\\"onerror=1")');
  assert.match(html, /^<p><img src="\/api\/file\?path=%2Ftmp%2Fagent%2Fshot\.png" alt="&lt;b&gt;&quot;x&quot;&lt;\/b&gt;"/);
  assert.doesNotMatch(html, /" onerror|"onerror/);
});
