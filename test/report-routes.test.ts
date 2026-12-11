// "Report a problem" (#337) through serve and the CLI. No browser opens and nothing reaches GitHub: the CLI runs with
// no terminal, and printReport's tests use stand-ins for the browser and the clipboard.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, type Home } from "../src/home.ts";
import { startServer } from "../src/server/server.ts";
import { browserOpener, kindArg, printReport, type ReportIo } from "../src/report-cli.ts";
import { buildReport, CHECK_NAMES, PICK_KIND_AGAIN, LOGS_COPIED, LOGS_LEFT_OUT, NO_SCRUB, reportText, type Report } from "../src/report.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";
import { runnerRunFolder } from "./report-fixture.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));
const TOKEN = "Q2xhdWRlRmFrZVNlcnZlVG9rZW5Gb3JUZXN0czAxMjM0NTY";

async function serve(t: test.TestContext, runAdapters = [memoryRuns("t3", []).adapter], home: Home = openHome(join(temp("home"), "data"))) {
  const server = startServer({ workflowsDir: null, t3Cli: null, notify: () => {}, port: 0, token: TOKEN, home, runAdapters });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async <T>(path: string, token: string | null = TOKEN, body?: unknown) => {
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) };
    const res = await fetch(base + path, { method: body !== undefined ? "POST" : "GET", headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  };
}

test("the report routes need the API token", async (t) => {
  const get = await serve(t);
  for (const path of ["/api/report", "/api/runs/t3-run-1/report"]) {
    assert.equal((await get(path, null)).status, 401, path);
    assert.equal((await get(path, "not-the-token")).status, 401, path);
  }
});

test("GET /api/report is the general report: version and OS only, with the link", async (t) => {
  const get = await serve(t);
  const { status, data } = await get<Report>(`/api/report?what=${encodeURIComponent("The header menu is gone")}`);
  assert.equal(status, 200);
  assert.deepEqual(data.parts.map((p) => p.id), ["kind", "what", "version", "os"]);
  assert.equal(data.shipped, null);
  const q = new URL(data.url).searchParams;
  assert.equal(q.get("template"), "bug-report.yml");
  assert.match(q.get("environment")!, /^agentflows \d+\.\d+\.\d+\nOS: /);
  assert.equal(q.get("title"), "[agentflows itself misbehaved] The header menu is gone");
  assert.ok(!JSON.stringify(data).includes(TOKEN));
});

test("POST takes the same fields as a JSON body, so a long what-happened never goes in a URL, and needs the token", async (t) => {
  const get = await serve(t);
  // About 20k characters that would be ~60 KB percent-encoded: past Node's 16 KB header limit (a 431) as a query string.
  const what = `Zażółć gęślą jaźń ${"ł".repeat(20000)}`;
  const { status, data } = await get<Report>("/api/report", TOKEN, { what, kind: "the agent did something wrong" });
  assert.equal(status, 200);
  assert.equal(data.kind, "the agent did something wrong");
  assert.ok(data.parts.find((p) => p.id === "what")!.text.startsWith("Zażółć gęślą jaźń ł"));
  assert.equal((await get("/api/report", null, { what: "x" })).status, 401);
  assert.equal((await get("/api/runs/t3-run-1/report", null, { what: "x" })).status, 401);
});

test("POST refuses a body that isn't an object of strings with a 400 that says why, rather than dropping fields", async (t) => {
  const get = await serve(t);
  for (const body of [null, ["what"], "what"]) {
    const res = await get<{ error: string }>("/api/report", TOKEN, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.data.error, /JSON object/);
  }
  const res = await get<{ error: string }>("/api/report", TOKEN, { what: "x", logs: true, exclude: ["os"] });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, 'Report fields are strings; "logs", "exclude" aren\'t.');
  const one = await get<{ error: string }>("/api/report", TOKEN, { what: 5 });
  assert.equal(one.data.error, 'Report fields are strings; "what" isn\'t.');
});

test("GET /api/runs/<id>/report reports a T3 run, scrubbed, never with its inputs, logs unticked; a bad kind or item is a 400", async (t) => {
  const project = temp("project");
  const run = memoryRun(
    { runId: "t3-run-1", workflow: "flow-my-release-train", version: 4, status: "stopped", input: { project, ticket: "CONFIDENTIAL-TICKET-BODY-99" } },
    [{ name: "ship", kind: "agent", status: "failed", detail: `Cause([Fail(Error: push refused in ${project} with ${TOKEN})])`, endedAt: "2026-12-11T10:00:00.000Z" }],
  );
  const get = await serve(t, [memoryRuns("t3", [run]).adapter]);
  const { status, data } = await get<Report>(`/api/runs/t3-run-1/report?what=x&kind=${encodeURIComponent("the agent did something wrong")}`);
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.shipped, false);
  assert.deepEqual(data.kinds, ["agentflows itself misbehaved", "the agent did something wrong"]);
  assert.match(data.fields.environment, /Engine: T3 Code/);
  assert.equal(data.fields.flow.split("\n")[2], "Error: push refused in <project> with <token>");
  const all = JSON.stringify(data);
  for (const leak of [TOKEN, project, "CONFIDENTIAL-TICKET-BODY-99"]) assert.ok(!all.includes(leak), leak);
  assert.equal((await get<{ error: string }>("/api/runs/t3-run-1/report?kind=bogus")).status, 400);
  const shippedKind = await get<{ error: string }>(`/api/runs/t3-run-1/report?kind=${encodeURIComponent("a flow agentflows ships misbehaved")}`);
  assert.equal(shippedKind.status, 400);
  assert.match(shippedKind.data.error, /didn't ship/);
  assert.equal((await get("/api/runs/t3-run-1/report?exclude=input")).status, 400);
  const less = await get<Report>("/api/runs/t3-run-1/report?exclude=error,skills");
  assert.ok(!less.data.fields.flow.includes("Error:"));
  assert.equal((await get("/api/runs/nope/report")).status, 404);
});

/** Runs `agentflows <args>` with no terminal (stdin a pipe), so it asks nothing and opens no browser. */
const repo = new URL("..", import.meta.url).pathname;
const cli = (home: string, args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    const child = execFile(process.execPath, [join(repo, "src", "cli.ts"), ...args], { env: { ...process.env, CI: "", AGENTFLOWS_HOME: home, AGENTFLOWS_T3_CLI: "", AGENTFLOWS_NO_BROWSER: "1" } }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });

test("agentflows report <run> prints the scrubbed report and the link; --logs adds the scrubbed tails; nothing opens", async () => {
  const home = temp("cli-home");
  const project = temp("cli-project");
  writeFileSync(join(home, "server.token"), `${TOKEN}\n`);
  mkdirSync(join(home, "runs"), { recursive: true });
  const { input, prompt } = runnerRunFolder(project, join(home, "runs"), `serve link http://127.0.0.1:4747/#token=${TOKEN}\n`);
  const plain = await cli(home, ["report", "run-implement-chain-m4x9k2a", "--what", "Build failed twice", "--kind", "agent"]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^Title: \[the agent did something wrong\] Build failed twice$/m);
  assert.match(plain.stdout, /Failed step: build \(agent\)/);
  assert.match(plain.stdout, /^https:\/\/github\.com\/adamTrz\/agentflows\/issues\/new\?template=bug-report\.yml&title=/m);
  assert.doesNotMatch(plain.stdout, /## Logs/);
  assert.match(plain.stderr, /Not opened in a browser/);
  const withLogs = await cli(home, ["report", "run-implement-chain-m4x9k2a", "--what", "Build failed twice", "--logs"]);
  assert.equal(withLogs.code, 0, withLogs.stderr);
  assert.match(withLogs.stdout, /## Logs\n--- end of build's output ---/);
  assert.match(withLogs.stdout, /serve link http:\/\/127\.0\.0\.1:4747\/#token=<token>/);
  const out = withLogs.stdout + withLogs.stderr;
  for (const leak of [TOKEN, project, input.ticket, prompt, "ghp_R3aLlyL00king"]) assert.ok(!out.includes(leak), leak);
  assert.match(out, /Scrubbed: .*paths?.*token/);
});

test("agentflows report with no run is the general report, a bad kind is refused, and --help documents the command", async () => {
  const home = temp("cli-home");
  const general = await cli(home, ["report", "--what", "Install hangs"]);
  assert.equal(general.code, 0, general.stderr);
  assert.match(general.stdout, /## Environment\nagentflows \d/);
  assert.doesNotMatch(general.stdout, /## Flow/);
  const bad = await cli(home, ["report", "--kind", "everything"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /Unknown kind "everything"/);
  const help = await cli(home, ["--help"]);
  assert.match(help.stdout, /report \[run\] \[--what <text>\] \[--kind agentflows\|flow\|agent\] \[--logs\] \[--copy\]/);
});

test("agentflows report refuses an id that can't name a run, and says so for a run it can't find", async () => {
  const home = temp("cli-home");
  const odd = await cli(home, ["report", "../x"]);
  assert.equal(odd.code, 1);
  assert.match(odd.stderr, /^Not a run id Flows can report on: "\.\.\/x"$/m);
  const unknown = await cli(home, ["report", "run-nope"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^No run run-nope in /m);
});

test("printReport says the logs were left out when the copy fails or wasn't asked for", async () => {
  const big = Array.from({ length: 60 }, () => "x ".repeat(200)).join("\n");
  const failing = standIn({ copy: async () => "pbcopy is missing" });
  const r = await printReport({ what: "w", copy: true }, (what, copied) => tiny(what, big, copied), failing.io);
  assert.equal(new URL(r.url).searchParams.get("logs"), LOGS_LEFT_OUT);
  assert.ok(failing.calls.notes.some((n) => /Could not copy the logs: pbcopy is missing/.test(n)));
  assert.ok(failing.calls.shown[0].includes("x x x"), "the logs are printed");
  const plain = standIn();
  const p = await printReport({ what: "w" }, (what, copied) => tiny(what, big, copied), plain.io);
  assert.equal(new URL(p.url).searchParams.get("logs"), LOGS_LEFT_OUT);
  assert.deepEqual(plain.calls.copied, []);
});

test("GET /api/runs/<id>/report scrubs a project folder with a space in its encoded spellings", async (t) => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "Client Payroll-")));
  const run = memoryRun({ runId: "t3-run-2", status: "stopped", input: { project } }, [{ name: "ship", kind: "agent", status: "failed", detail: `Cause([Fail(Error: wrote file://${encodeURI(project)}/out.pdf and ${project.replaceAll(" ", "+")})])`, endedAt: "2026-12-11T10:00:00.000Z" }]);
  const get = await serve(t, [memoryRuns("t3", [run]).adapter]);
  const { status, data } = await get<Report>("/api/runs/t3-run-2/report?logs=1");
  assert.equal(status, 200);
  assert.match(data.fields.flow, /Error: wrote file:\/\/<project>\/out\.pdf and <project>/);
  assert.ok(!JSON.stringify(data).includes("Payroll"));
});

test("--kind takes a short name or the form's wording", () => {
  assert.equal(kindArg("flow"), "a flow agentflows ships misbehaved");
  assert.equal(kindArg("the agent did something wrong"), "the agent did something wrong");
  assert.equal(kindArg(undefined), undefined);
  assert.throws(() => kindArg("other"), /Unknown kind/);
});

function standIn(over: Partial<ReportIo> = {}) {
  const calls = { opened: [] as string[], copied: [] as string[], shown: [] as string[], notes: [] as string[], asked: 0 };
  const io: ReportIo = {
    terminal: false,
    ask: async () => (calls.asked++, "typed on the terminal"),
    open: async (url) => (calls.opened.push(url), null),
    copy: async (text) => (calls.copied.push(text), null),
    show: (t) => calls.shown.push(t),
    note: (t) => calls.notes.push(t),
    ...over,
  };
  return { io, calls };
}
const tiny = (what: string, logs = "", logsCopied = false) =>
  buildReport({ version: "0.10.0", os: "test-os", run: null, logs: logs ? [{ title: "runner.log", text: logs }] : [] }, NO_SCRUB, { what, include: { logs: !!logs }, logsCopied });

test("printReport asks what happened on a terminal, opens the link, and copies the logs when they don't fit", async () => {
  const asked = standIn({ terminal: true });
  const r = await printReport({}, (what) => tiny(what), asked.io);
  assert.equal(asked.calls.asked, 1);
  assert.equal(r.fields.what, "Kind: agentflows itself misbehaved\n\ntyped on the terminal");
  assert.deepEqual(asked.calls.opened, [r.url]);

  const quiet = standIn();
  await printReport({}, (what) => tiny(what), quiet.io);
  assert.equal(quiet.calls.asked, 0, "no terminal: nothing is asked");

  const big = Array.from({ length: 60 }, () => "x ".repeat(200)).join("\n");
  const over = standIn();
  const o = await printReport({ what: "w", copy: true }, (what, copied) => tiny(what, big, copied), over.io);
  assert.equal(o.logsLeftOut, true);
  assert.equal(new URL(o.url).searchParams.get("logs"), LOGS_COPIED);
  assert.deepEqual(over.calls.copied, [o.logs]);
  assert.ok(over.calls.notes.some((n) => /Copied the logs/.test(n)));
});

test("agentflows report tells the person to check for their project or repo name before submitting (#357), on stderr", async () => {
  const shown = standIn();
  const r = await printReport({ what: "w" }, (what) => tiny(what), shown.io);
  assert.ok(shown.calls.notes.includes("Check for your project or repo name before you submit."));
  // GitHub can't pre-fill the form's Kind dropdown, so the CLI says to pick it again there.
  assert.ok(shown.calls.notes.includes("Pick the kind again on GitHub; it can't be pre-filled."));
  // stdout (`agentflows report > file`) holds only the report and the link.
  assert.deepEqual(shown.calls.shown, [reportText(r), `\nFile it on GitHub (you check it and submit it there; nothing is sent until you do):\n${r.url}`]);
  assert.equal(PICK_KIND_AGAIN, "Pick the kind again on GitHub; it can't be pre-filled.");
  assert.equal(CHECK_NAMES, "Check for your project or repo name before you submit.");
});

test("the browser opener opens nothing without a terminal, with AGENTFLOWS_NO_BROWSER, or for a link that isn't GitHub's", async () => {
  const url = "https://github.com/adamTrz/agentflows/issues/new";
  assert.match((await browserOpener({ terminal: false, env: {}, platform: "darwin" })(url))!, /no terminal/);
  assert.match((await browserOpener({ terminal: true, env: { AGENTFLOWS_NO_BROWSER: "1" }, platform: "darwin" })(url))!, /AGENTFLOWS_NO_BROWSER/);
  assert.match((await browserOpener({ terminal: true, env: {}, platform: "darwin" })("https://evil.example/"))!, /not a GitHub link/);
  assert.match((await browserOpener({ terminal: true, env: {}, platform: "linux" })(url))!, /no browser/);
});
