// The repo's Actions allow-list (ACTION_PATTERNS in scripts/setup-repo-security.sh) must cover every action
// a workflow runs, including the ones the pinned claude-code-action runs inside itself (#253). An action
// that isn't GitHub-owned and isn't on the list fails its job at "Set up job".
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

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
const allowed = (uses: string) => githubOwned(uses) || patterns.some((p) => glob(p).test(uses));

const missing = (where: string, uses: string[]) =>
  uses
    .filter((u) => !allowed(u))
    .map((u) => `${where} uses ${u}: add the pattern "${u}" to ACTION_PATTERNS in scripts/setup-repo-security.sh and to the repo's Actions allow-list (Settings → Actions → General)`);

/** True when a fetch failed because the machine has no network: the host doesn't resolve or no route exists. */
const offline = (error: unknown) => {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  return typeof code === "string" && ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"].includes(code);
};

const workflows = readdirSync(new URL(".github/workflows/", root))
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: `.github/workflows/${f}`, yaml: readFileSync(new URL(`.github/workflows/${f}`, root), "utf8") }));

test("ACTION_PATTERNS is sorted, so check_actions can compare it with gh's sorted list", () => {
  assert.deepEqual(patterns, [...patterns].sort());
  assert.ok(patterns.includes("anthropics/claude-code-action@*"));
});

test("the allow-list matcher reads patterns the way GitHub does", () => {
  assert.ok(allowed("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
  assert.ok(allowed("anthropics/claude-code-action@79726e053e92242dd7646f03bbe761ca2a2a6aa6"));
  assert.ok(allowed("oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6"));
  assert.ok(!allowed("oven-sh/setup-bun@0000000000000000000000000000000000000000"));
  assert.ok(!allowed("someone/else@v1"));
  assert.match(missing("x.yml", ["someone/else@abc"])[0], /add the pattern "someone\/else@abc" to ACTION_PATTERNS/);
});

test("only a missing network counts as offline; a timeout or reset fails the check", async () => {
  const failure = async (url: string) => fetch(url).then(() => assert.fail("fetch succeeded"), (error: unknown) => error);
  assert.ok(offline(await failure("http://host.invalid/")), "an unresolvable host is offline");
  assert.ok(!offline(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })));
  assert.ok(!offline(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
  assert.ok(!offline(new assert.AssertionError({ message: "fetching x", actual: 404, expected: 200, operator: "strictEqual" })));
});

test("every action the workflows use is GitHub-owned or on the allow-list", () => {
  assert.deepEqual(workflows.flatMap(({ file, yaml }) => missing(file, usesIn(yaml))), []);
});

test("every action the pinned claude-code-action uses inside itself is on the allow-list", async (t) => {
  const pins = [...new Set(workflows.flatMap(({ yaml }) => usesIn(yaml)).filter((u) => u.startsWith("anthropics/claude-code-action@")))];
  assert.ok(pins.length > 0, "no workflow uses anthropics/claude-code-action");
  const problems: string[] = [];
  for (const pin of pins) {
    const sha = pin.slice(pin.indexOf("@") + 1);
    for (const path of ["action.yml", "base-action/action.yml"]) {
      const url = `https://raw.githubusercontent.com/anthropics/claude-code-action/${sha}/${path}`;
      let text: string;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        assert.equal(res.status, 200, `fetching ${url}`);
        text = await res.text();
      } catch (error) {
        // Skip only on a machine with no network at all, never in CI: a slow or flaky network fails,
        // so a pass always means the list was read.
        if (!process.env.CI && offline(error)) {
          t.skip(`offline, can't fetch ${url}: ${(error as Error).message}`);
          return;
        }
        throw error;
      }
      problems.push(...missing(`claude-code-action@${sha.slice(0, 7)} ${path}`, usesIn(text)));
    }
  }
  assert.deepEqual(problems, []);
});
