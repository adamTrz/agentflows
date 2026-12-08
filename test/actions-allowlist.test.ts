// The repo's Actions allow-list (ACTION_PATTERNS in scripts/setup-repo-security.sh) must cover every action
// a workflow runs, including the ones the pinned claude-code-action runs inside itself (#253). An action
// that isn't GitHub-owned and isn't on the list fails its job at "Set up job".
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { isCI } from "../src/ci.ts";

const root = new URL("../", import.meta.url);
const wizard = readFileSync(new URL("scripts/setup-repo-security.sh", root), "utf8");

const patterns = (() => {
  const block = wizard.match(/^ACTION_PATTERNS=\(\n([\s\S]*?)\n\)$/m);
  assert.ok(block, "ACTION_PATTERNS=( ... ) not found in scripts/setup-repo-security.sh");
  return block[1].split("\n").map((line) => {
    const entry = line.trim().match(/^"([^"]+)"$/);
    assert.ok(entry, `unexpected ACTION_PATTERNS line: ${line}`);
    return entry[1];
  });
})();

/** The `uses:` values in a workflow or action file, without comments or quotes. */
const usesIn = (yaml: string) =>
  [...yaml.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/gm)].map((m) => m[1]);

/** GitHub-owned actions are allowed by "Allow actions created by GitHub"; local and docker ones need no entry. */
const githubOwned = (uses: string) => /^(actions|github)\//.test(uses) || uses.startsWith("./") || uses.startsWith("docker://");

const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
const allowed = (uses: string, list = patterns) => githubOwned(uses) || list.some((p) => glob(p).test(uses));

const missing = (where: string, uses: string[]) =>
  uses
    .filter((u) => !allowed(u))
    .map((u) => `${where} uses ${u}: add the pattern "${u}" to ACTION_PATTERNS in scripts/setup-repo-security.sh and to the repo's Actions allow-list (Settings → Actions → General)`);

/** True when a fetch failed because the machine has no network: the host doesn't resolve or no route exists.
 * Walks the whole cause chain, since a proxy wraps the network error one level deeper. */
const offline = (error: unknown): boolean => {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === "string" && ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"].includes(e.code)) return true;
  }
  return false;
};

/** The files in a .tar.gz, by path. Reads ustar and pax `path` headers; enough for a GitHub source archive. */
const untar = (gz: Uint8Array) => {
  const tar = gunzipSync(gz);
  const files = new Map<string, string>();
  const field = (at: number, len: number) => tar.subarray(at, at + len).toString("utf8").replace(/\0.*$/s, "");
  let paxPath: string | undefined;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = parseInt(field(at + 124, 12).trim() || "0", 8);
    const type = field(at + 156, 1);
    const prefix = field(at + 345, 155);
    const name = paxPath ?? (prefix ? `${prefix}/${field(at, 100)}` : field(at, 100));
    const body = tar.subarray(at + 512, at + 512 + size).toString("utf8");
    paxPath = undefined;
    if (type === "x") paxPath = body.match(/^\d+ path=(.*)$/m)?.[1];
    else if (type === "0" || type === "") files.set(name, body);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
};

const workflows = readdirSync(new URL(".github/workflows/", root))
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: `.github/workflows/${f}`, yaml: readFileSync(new URL(`.github/workflows/${f}`, root), "utf8") }));

test("ACTION_PATTERNS has no quotes, which check_actions' JSON comparison can't hold, and matches the research doc", () => {
  assert.ok(patterns.every((p) => !p.includes('"')), "a pattern contains a double quote");
  const doc = readFileSync(new URL("docs/research/external-contributions.md", root), "utf8");
  const line = doc.split("\n").find((l) => l.includes("**Actions → General → Actions permissions**"));
  assert.ok(line, "section 4.5 item 3 not found in docs/research/external-contributions.md");
  const listed = [...line.matchAll(/`([\w.-]+\/[\w.-]+@[^`]+)`/g)].map((m) => m[1]);
  assert.deepEqual(new Set(listed), new Set(patterns));
});

test("the allow-list matcher reads patterns the way GitHub does", () => {
  // Synthetic patterns, so dropping a real entry from ACTION_PATTERNS fails only the doc check above.
  const list = ["owner/any@*", "owner/pinned@0c5077e51419868618aeaa5fe8019c62421857d6"];
  assert.ok(allowed("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", list), "GitHub-owned needs no pattern");
  assert.ok(allowed("owner/any@79726e053e92242dd7646f03bbe761ca2a2a6aa6", list));
  assert.ok(allowed("owner/pinned@0c5077e51419868618aeaa5fe8019c62421857d6", list));
  assert.ok(!allowed("owner/pinned@0000000000000000000000000000000000000000", list));
  assert.ok(!allowed("owner/any-other@v1", list));
  assert.ok(!allowed("someone/else@v1", list));
  assert.match(missing("x.yml", ["someone/else@abc"])[0], /add the pattern "someone\/else@abc" to ACTION_PATTERNS/);
});

test("only a missing network counts as offline; a timeout or reset fails the check", async () => {
  const failure = async (url: string) => fetch(url).then(() => assert.fail("fetch succeeded"), (error: unknown) => error);
  assert.ok(offline(await failure("http://host.invalid/")), "an unresolvable host is offline");
  assert.ok(!offline(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })));
  assert.ok(!offline(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
  assert.ok(offline(new TypeError("fetch failed", { cause: new Error("proxy", { cause: { code: "ENOTFOUND" } }) })), "a proxied ENOTFOUND");
  assert.ok(!offline(new assert.AssertionError({ message: "fetching x", actual: 404, expected: 200, operator: "strictEqual" })));
});

test("every action the workflows use is GitHub-owned or on the allow-list", () => {
  assert.deepEqual(workflows.flatMap(({ file, yaml }) => missing(file, usesIn(yaml))), []);
});

test("isCI reads CI the way the CLI does", () => {
  for (const CI of ["true", "1", "yes"]) assert.ok(isCI({ CI }), CI);
  for (const CI of [undefined, "", "0", "false", "no", " FALSE "]) assert.ok(!isCI({ CI }), String(CI));
});

test("the tar reader finds every action.yml in a GitHub source archive", () => {
  const header = (name: string, size: number, type: string) => {
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write(size.toString(8).padStart(11, "0"), 124);
    h.write(type, 156);
    return h;
  };
  const entry = (name: string, body: string, type = "0") =>
    Buffer.concat([header(name, Buffer.byteLength(body), type), Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512)]);
  const long = `repo-sha/${"d".repeat(120)}/action.yml`;
  const pax = `${long.length + 10} path=${long}\n`;
  const tar = Buffer.concat([entry("repo-sha/action.yml", "uses: a/b@1"), entry("pax", pax, "x"), entry("ignored", "uses: c/d@2"), Buffer.alloc(1024)]);
  assert.deepEqual([...untar(gzipSync(tar))], [["repo-sha/action.yml", "uses: a/b@1"], [long, "uses: c/d@2"]]);
});

test("every action the pinned claude-code-action uses inside itself is on the allow-list", async (t) => {
  const pins = [...new Set(workflows.flatMap(({ yaml }) => usesIn(yaml)).filter((u) => u.startsWith("anthropics/claude-code-action@")))];
  assert.ok(pins.length > 0, "no workflow uses anthropics/claude-code-action");
  const problems: string[] = [];
  for (const pin of pins) {
    const ref = pin.slice(pin.indexOf("@") + 1);
    assert.match(ref, /^[0-9a-f]{40}$/, `${pin}: pin claude-code-action to a full commit SHA, so this check reads the tree that runs`);
    // The whole tree at that SHA, so a composite action upstream adds or moves is read too.
    const url = `https://codeload.github.com/anthropics/claude-code-action/tar.gz/${ref}`;
    let archive: Uint8Array;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      assert.equal(res.status, 200, `downloading ${url}`);
      archive = new Uint8Array(await res.arrayBuffer());
    } catch (error) {
      // Skip only on a machine with no network at all, never in CI: a slow or flaky network fails,
      // so a pass always means the list was read.
      if (!isCI() && offline(error)) {
        t.skip(`offline, can't download ${url}: ${(error as Error).message}`);
        return;
      }
      throw error;
    }
    const actions = [...untar(archive)].filter(([path]) => /(^|\/)action\.ya?ml$/.test(path) && !path.includes("/node_modules/"));
    assert.ok(actions.some(([path]) => /^[^/]+\/action\.ya?ml$/.test(path)), `no action.yml at the root of ${url}`);
    for (const [path, yaml] of actions) {
      problems.push(...missing(`claude-code-action@${ref.slice(0, 7)} ${path.slice(path.indexOf("/") + 1)}`, usesIn(yaml)));
    }
  }
  assert.deepEqual(problems, []);
});
