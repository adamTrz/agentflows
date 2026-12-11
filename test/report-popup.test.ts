// The run page's "Report a problem" pop-up (#338): which runs offer it, and the link it opens as the person ticks items,
// edits the logs and picks a kind. Nothing is submitted: the tests read the link's contents and length, and the browser's
// clipboard and new tab are stand-ins.
import assert from "node:assert/strict";
import test from "node:test";
import { buildReport, LOGS_COPIED, LOGS_LEFT_OUT, NO_SCRUB, REPORT_KINDS, reportText, URL_LIMIT, type ReportFacts } from "../src/report.ts";
import type { RunStatus } from "../src/model/run.ts";
import { copyReport, draftOf, draftReport, logsScrubNote, openOnGitHub, runEndActions, browserOf, cutNotice, openedNote, CHECK_NAMES, PICK_KIND_AGAIN, type Browser } from "../web/src/report-popup.ts";

const facts = (o: { shipped?: boolean; logs?: string } = {}): ReportFacts => ({
  version: "0.10.0",
  os: "macOS 26.1 (arm64)",
  run: {
    engine: "runner",
    agents: [{ id: "claude", version: "0.31.0" }],
    flow: { id: "implement-chain", version: 12, shipped: o.shipped ?? true },
    failed: { step: "build", kind: "agent" },
    error: "the agent's session closed",
    skills: ["tdd"],
  },
  logs: [{ title: "build output", text: o.logs ?? "Tests fail.\nnpm test exited 1" }],
});
const report = (o: Parameters<typeof facts>[0] = {}) => buildReport(facts(o), NO_SCRUB, { what: "The build step stopped" });
const query = (url: string) => new URL(url).searchParams;

/** A clipboard and tab that record what happens, in order. */
function browser(o: { copyFails?: boolean; blocked?: boolean } = {}) {
  const seen: string[] = [];
  const b: Browser = {
    // Records the call when it is made: the write has to start before the tab takes focus.
    copy: (text) => {
      seen.push("copy");
      return Promise.resolve(text).then((t) => {
        if (o.copyFails) throw new Error("denied");
        copied.push(t);
      });
    },
    open: () => (seen.push("open"), o.blocked ? null : { go: (url) => void seen.push(`go:${url}`), close: () => void seen.push("close") }),
  };
  const copied: string[] = [];
  return { b, seen, copied };
}

test("the run header shows Report a problem on running, paused, failed and finished runs, after Edit flow", () => {
  const run = (status: RunStatus) => ({ status, parentRunId: null, input: { project: "/p" } });
  for (const status of ["running", "waiting"] satisfies RunStatus[]) assert.deepEqual(runEndActions(run(status)), ["Edit flow", "Report a problem"], status);
  for (const status of ["paused", "stopped", "completed", "cancelled"] satisfies RunStatus[]) assert.deepEqual(runEndActions(run(status)), ["Run again", "Edit flow", "Report a problem"], status);
  // A subflow's run can't be run again on its own, but can still be reported.
  assert.deepEqual(runEndActions({ ...run("stopped"), parentRunId: "run-parent" }), ["Edit flow", "Report a problem"]);
});

test("unticking an item takes it out of the link, and ticking it again puts it back", () => {
  const r = report();
  const d = draftOf(r);
  assert.match(query(draftReport(r, d).url).get("flow")!, /Failed step: build \(agent\)/);
  const off = { ...d, included: { ...d.included, step: false, agents: false } };
  const flow = query(draftReport(r, off).url).get("flow")!;
  const environment = query(draftReport(r, off).url).get("environment")!;
  assert.doesNotMatch(flow, /Failed step/);
  assert.match(flow, /Error: the agent's session closed/);
  assert.doesNotMatch(environment, /Agents:/);
  assert.match(query(draftReport(r, { ...off, included: { ...off.included, step: true } }).url).get("flow")!, /Failed step: build/);
});

test("the logs are off by default, and once ticked the logs box as edited is what the link carries", () => {
  const r = report({ logs: "Tests fail.\nsecret line the person deletes" });
  const d = draftOf(r);
  assert.equal(d.included.logs, false);
  assert.equal(query(draftReport(r, d).url).get("logs"), null);
  const on = { ...d, included: { ...d.included, logs: true } };
  assert.match(query(draftReport(r, on).url).get("logs")!, /secret line the person deletes/);
  const edited = { ...on, logs: "--- build output ---\nTests fail." };
  const logs = query(draftReport(r, edited).url).get("logs")!;
  assert.equal(logs, "--- build output ---\nTests fail.");
  assert.ok(!draftReport(r, edited).url.includes("secret"));
  assert.ok(!reportText(draftReport(r, edited)).includes("secret line"));
});

test("the logs box shows serve's scrub count, and the report counts it only while the logs are ticked", () => {
  const r = buildReport(facts({ logs: "in /Users/jane/acme-app/web\nghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234" }), { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"] }, { what: "x" });
  assert.equal(logsScrubNote(r), "1 path, 1 token removed");
  const d = draftOf(r);
  assert.equal(draftReport(r, d).scrubNote, "Nothing scrubbed");
  assert.equal(draftReport(r, { ...d, included: { ...d.included, logs: true } }).scrubNote, "1 path, 1 token removed");
});

test("the kind and what happened go in the link as picked and typed", () => {
  const r = report();
  const d = { ...draftOf(r), kind: REPORT_KINDS[2], what: "It said done but changed the wrong file" };
  const q = query(draftReport(r, d).url);
  assert.equal(q.get("title"), "[the agent did something wrong] It said done but changed the wrong file");
  assert.equal(q.get("what"), "Kind: the agent did something wrong\n\nIt said done but changed the wrong file");
  assert.equal(q.get("template"), "bug-report.yml");
  assert.ok(draftReport(r, d).url.startsWith("https://github.com/adamTrz/agentflows/issues/new?"));
});

test("a flow agentflows didn't ship hides the shipped-flow kind (the pop-up shows the own-flow note); a shipped flow offers all three", () => {
  const own = report({ shipped: false });
  assert.equal(own.shipped, false);
  assert.deepEqual(own.kinds, ["agentflows itself misbehaved", "the agent did something wrong"]);
  const shipped = report({ shipped: true });
  assert.equal(shipped.shipped, true);
  assert.deepEqual(shipped.kinds, [...REPORT_KINDS]);
});

test("Open on GitHub opens the tab first, then loads the link; logs that fit stay in it and nothing is copied", async () => {
  const r = report();
  const d = { ...draftOf(r), included: { ...draftOf(r).included, logs: true } };
  const { b, seen } = browser();
  const done = await openOnGitHub(r, d, b);
  assert.deepEqual(seen, ["open", `go:${done.url}`]);
  assert.equal(done.note, null);
  assert.match(query(done.url).get("logs")!, /Tests fail\./);
});

test("when the logs overflow the link, Open on GitHub copies them (as edited) and says so, and the link's logs field says they were copied", async () => {
  const long = Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(300)}`).join("\n");
  const r = report({ logs: long });
  const d = { ...draftOf(r), included: { ...draftOf(r).included, logs: true } };
  const edited = { ...d, logs: `${d.logs}\nmy note` };
  const { b, seen, copied } = browser();
  const done = await openOnGitHub(r, edited, b, async (d) => (seen.push("settled"), d));
  // The copy starts while the page still has focus: before the new tab opens and before the draft settles.
  assert.deepEqual(seen, ["copy", "open", "settled", `go:${done.url}`]);
  assert.deepEqual(copied, [edited.logs.trim()]);
  assert.equal(query(done.url).get("logs"), LOGS_COPIED);
  assert.ok(done.url.length <= URL_LIMIT);
  assert.match(done.note!, /didn't fit in the link, so they're on your clipboard/);
  assert.match(query(done.url).get("flow")!, /Failed step: build/);
  // Copy report always carries the whole logs.
  assert.ok(reportText(draftReport(r, edited)).includes("my note"));
});

test("when the copy fails, the link keeps the left-out wording and the pop-up points at Copy report", async () => {
  const long = Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(300)}`).join("\n");
  const r = report({ logs: long });
  const d = { ...draftOf(r), included: { ...draftOf(r).included, logs: true } };
  const done = await openOnGitHub(r, d, browser({ copyFails: true }).b);
  assert.equal(query(done.url).get("logs"), LOGS_LEFT_OUT);
  assert.match(done.note!, /couldn't be copied: use Copy report/);
});

test("a blocked tab is reported, and a draft still settling is awaited after the tab opens", async () => {
  const r = report();
  const blocked = await openOnGitHub(r, draftOf(r), browser({ blocked: true }).b);
  assert.equal(blocked.opened, false);
  assert.match(blocked.note!, /blocked the new tab/);
  const { b, seen } = browser();
  const done = await openOnGitHub(r, draftOf(r), b, async (d) => (seen.push("settled"), { ...d, what: "Scrubbed words" }));
  assert.deepEqual(seen.slice(0, 2), ["open", "settled"]);
  assert.equal(query(done.url).get("title"), "[agentflows itself misbehaved] Scrubbed words");
});

test("when the draft can't be made (serve didn't answer), the blank tab is closed and the error goes to the pop-up", async () => {
  const r = report();
  const { b, seen } = browser();
  await assert.rejects(openOnGitHub(r, draftOf(r), b, async () => Promise.reject(new Error("serve is gone"))), /serve is gone/);
  assert.deepEqual(seen, ["open", "close"]);
});

test("Copy report waits for what happened to be scrubbed, so it never copies the text the last render drew", async () => {
  const r = report();
  const typed = { ...draftOf(r), what: "Broke in /Users/jane/acme-app" };
  const copied: string[] = [];
  const order: string[] = [];
  const note = await copyReport(r, typed, (t) => (order.push(typeof t === "string" ? "copy text" : "copy promise"), Promise.resolve(t).then((x) => void copied.push(x))), async (d) => (order.push("settled"), { ...d, what: "Broke in <project>" }));
  assert.equal(note, "Report copied.");
  // The clipboard gets a promise straight from the click (Safari's activation), which resolves to the scrubbed text.
  assert.deepEqual(order, ["settled", "copy promise"]);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /Broke in <project>/);
  assert.ok(!copied[0].includes("/Users/jane"));
  const refused = await copyReport(r, typed, async () => Promise.reject(new Error("denied")));
  assert.equal(refused, "The browser didn't let the page copy the report.");
});

test("a draft that can't be made is Copy report's error, not the clipboard's", async () => {
  const r = report();
  await assert.rejects(copyReport(r, draftOf(r), (t) => Promise.resolve(t).then(() => {}), async () => Promise.reject(new Error("serve is gone"))), /serve is gone/);
});

test("logs that fit before the scrub but not after are still copied, and the wording follows whether the copy worked", async () => {
  const r = report();
  const d = { ...draftOf(r), included: { ...draftOf(r).included, logs: true } };
  const { b, seen, copied } = browser();
  const long = "w ".repeat(3000);
  const done = await openOnGitHub(r, d, b, async (x) => ({ ...x, what: long }));
  assert.deepEqual(seen.slice(0, 2), ["open", "copy"]);
  assert.equal(copied.length, 1);
  assert.equal(new URL(done.url).searchParams.get("logs"), LOGS_COPIED);
});

/** A clipboard and window that record the order of the browser calls themselves, as they are made. */
function realish(o: { item?: boolean } = {}) {
  const calls: string[] = [];
  const clipboard = {
    writeText: (t: string) => (calls.push(`writeText:${t.length}`), Promise.resolve()),
    write: (items: unknown[]) => (calls.push(`write:${items.length}`), Promise.resolve()),
  };
  const win = { open: () => (calls.push("window.open"), { opener: {}, location: { href: "" }, close: () => calls.push("close") }) };
  const Item = o.item ? (class {
        parts: Record<string, Promise<Blob>>;
        constructor(parts: Record<string, Promise<Blob>>) {
          this.parts = parts;
        }
      } as unknown as typeof ClipboardItem) : null;
  return { calls, b: browserOf(clipboard as unknown as Clipboard, win as unknown as Window, Item) };
}

test("the browser adapter writes overflowing logs before window.open is called, not on a later tick", async () => {
  const long = Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(300)}`).join("\n");
  const r = report({ logs: long });
  const d = { ...draftOf(r), included: { ...draftOf(r).included, logs: true } };
  const { calls, b } = realish();
  await openOnGitHub(r, d, b, async (x) => (calls.push("settled"), x));
  assert.deepEqual(calls.slice(0, 3), [`writeText:${d.logs.trim().length}`, "window.open", "settled"]);
});

test("Copy report hands the clipboard a ClipboardItem inside the click, before the scrub answers", async () => {
  const r = report();
  const { calls, b } = realish({ item: true });
  let answer!: () => void;
  const scrubbed = new Promise<void>((res) => (answer = res));
  const done = copyReport(r, draftOf(r), b.copy, async (x) => (await scrubbed, calls.push("settled"), x));
  assert.deepEqual(calls, ["write:1"]);
  answer();
  assert.equal(await done, "Report copied.");
});

test("logs that overflow before the scrub but fit after it stay in the link, and the note says they were copied too", async () => {
  const r = report();
  const d = { ...draftOf(r), what: "w ".repeat(3000), included: { ...draftOf(r).included, logs: true } };
  const { b, copied } = browser();
  const done = await openOnGitHub(r, d, b, async (x) => ({ ...x, what: "short" }));
  assert.equal(copied.length, 1);
  assert.match(new URL(done.url).searchParams.get("logs")!, /Tests fail\./);
  assert.match(done.note!, /fit in the link once what happened was scrubbed, so they're in it; they're on your clipboard too/);
});

test("the cut notice survives the buttons: Open on GitHub and Copy report keep it, even when the blur scrub already ran", async () => {
  const r = report();
  const cut = `${"w".repeat(4000)} [cut]`;
  assert.equal(cutNotice("short"), null);
  // Typed, not cut: the person's own text ending in " [cut]" is shorter than serve's cut, which the box can't reach.
  assert.equal(cutNotice("see the log line marked [cut]"), null);
  assert.equal(cutNotice(`${"w".repeat(3994)} [cut]`), null);
  assert.match(cutNotice(cut)!, /more than 4000 characters once scrubbed, so its end was cut/);
  // The blur already scrubbed: the settled draft is the cut text, with no scrub request of its own.
  const already = { ...draftOf(r), what: cut };
  const done = await openOnGitHub(r, already, browser().b, async (d) => d);
  assert.equal(openedNote(done), `Opened on GitHub: add any attachments there, then submit. ${cutNotice(cut)}`);
  const copied = await copyReport(r, already, (t) => Promise.resolve(t).then(() => {}), async (d) => d);
  assert.equal(copied, `Report copied. ${cutNotice(cut)}`);
  assert.equal(openedNote({ note: null, notice: null }), "Opened on GitHub: add any attachments there, then submit.");
});

test("the pop-up's names line is the one agentflows report prints", () => {
  assert.equal(CHECK_NAMES, "Check for your project or repo name before you submit.");
  assert.equal(PICK_KIND_AGAIN, "Pick the kind again on GitHub; it can't be pre-filled.");
});

test("the pop-up's report counts what scrubbing took out of every item that goes, not only the logs", () => {
  const f = facts();
  const r = buildReport({ ...f, run: { ...f.run!, error: "failed in /Users/jane/acme-app/src/x.ts" } }, { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"] }, { what: "x" });
  const d = draftOf(r);
  assert.equal(draftReport(r, d).scrubNote, "1 path removed");
  assert.match(reportText(draftReport(r, d)), /Scrubbed: 1 path removed\./);
  assert.equal(draftReport(r, { ...d, included: { ...d.included, error: false } }).scrubNote, "Nothing scrubbed");
});
