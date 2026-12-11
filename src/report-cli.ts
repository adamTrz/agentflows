// `agentflows report [run]` (#337): prints the scrubbed report and its pre-filled GitHub issue link, and opens the link
// when a browser is available. Nothing is posted: the person checks the report and submits it on GitHub.
import { execNoShell } from "./handoff.ts";
import { CHECK_NAMES, isReportKind, PICK_KIND_AGAIN, REPORT_KINDS, reportText, type Report, type ReportKind } from "./report.ts";
import { which } from "./which.ts";

/** Short names for `--kind`, besides the form's own wording. */
const KIND_ALIASES: Record<string, ReportKind> = { agentflows: REPORT_KINDS[0], flow: REPORT_KINDS[1], agent: REPORT_KINDS[2] };

/** The kind `--kind` names, by short name (agentflows, flow, agent) or the form's wording; undefined when not given. */
export function kindArg(arg: string | undefined): ReportKind | undefined {
  if (arg === undefined) return undefined;
  const kind = KIND_ALIASES[arg.trim().toLowerCase()] ?? arg.trim();
  if (!isReportKind(kind)) throw new Error(`Unknown kind "${arg}". Pick one of: ${Object.keys(KIND_ALIASES).join(", ")}.`);
  return kind;
}

/** What `printReport` reaches outside itself; the CLI passes this machine, tests pass stand-ins. */
export type ReportIo = {
  /** Whether there is a terminal to ask on: stdin is one and CI is not set. */
  terminal: boolean;
  ask: (question: string) => Promise<string>;
  /** Opens the link in a browser, or returns why it can't (null when it opened). */
  open: (url: string) => Promise<string | null>;
  /** Puts text on the clipboard, or returns why it can't (null when it did). */
  copy: (text: string) => Promise<string | null>;
  /** The report and the link (stdout). */
  show: (text: string) => void;
  /** Notes (stderr). */
  note: (text: string) => void;
};

/**
 * Asks what happened when `what` is missing and there is a terminal, builds the report through `build`, copies it with
 * `copy` (the logs when they didn't fit in the link, else the whole report), prints it and the link, and opens the link.
 * The link's logs field says the logs were copied only when they were: a failed copy rebuilds it saying they were left out.
 */
export async function printReport(o: { what?: string; copy?: boolean }, build: (what: string, logsCopied: boolean) => Report, io: ReportIo) {
  let what = o.what ?? "";
  if (o.what === undefined && io.terminal) what = (await io.ask("What happened? (one line; you can add more on GitHub)")).trim();
  let report = build(what, !!o.copy);
  let copied: string | null = null;
  if (o.copy) {
    const which = report.logsLeftOut ? "the logs" : "the report";
    const failed = await io.copy(report.logsLeftOut ? report.logs : reportText(report));
    if (failed && report.logsLeftOut) report = build(what, false);
    copied = failed ? `Could not copy ${which}: ${failed}` : `Copied ${which} to the clipboard, replacing what was there.`;
  }
  io.show(reportText(report));
  io.show(`\nFile it on GitHub (you check it and submit it there; nothing is sent until you do):\n${report.url}`);
  // Advice, not the report: stderr, so `agentflows report > file` holds only the report and its link.
  io.note(PICK_KIND_AGAIN);
  io.note(CHECK_NAMES);
  if (report.logsLeftOut) io.note(`The logs didn't fit in the link, so its Logs field says "${report.fields.logs}".${o.copy ? "" : " Copy them from the report above, or run again with --copy."}`);
  if (report.cut) io.note("Some text was cut to keep the link under GitHub's limit; add it on GitHub.");
  if (copied) io.note(copied);
  const notOpened = await io.open(report.url);
  if (notOpened) io.note(`Not opened in a browser (${notOpened}): open the link above yourself.`);
  return report;
}

/** This machine's opener: `open` on macOS, `xdg-open` on Linux with a display; only with a terminal and no CI. */
export function browserOpener(o: { terminal: boolean; env: NodeJS.ProcessEnv; platform: NodeJS.Platform }) {
  return async (url: string): Promise<string | null> => {
    if (!o.terminal) return "no terminal, or CI is set";
    if (o.env.AGENTFLOWS_NO_BROWSER) return "AGENTFLOWS_NO_BROWSER is set";
    if (!url.startsWith("https://github.com/")) return "not a GitHub link";
    const cmd = o.platform === "darwin" ? "open" : o.platform === "linux" && (o.env.DISPLAY || o.env.WAYLAND_DISPLAY) && which("xdg-open", o.env.PATH) ? "xdg-open" : null;
    if (!cmd) return "no browser found here";
    return execNoShell(cmd, [url]).then(
      () => null,
      (e: Error) => e.message.split("\n")[0],
    );
  };
}

/** The clipboard on macOS (`pbcopy`); elsewhere --copy says it can't. */
export const clipboard = (platform: NodeJS.Platform) => async (text: string) =>
  platform === "darwin" ? execNoShell("pbcopy", [], { input: text }).then(() => null, (e: Error) => e.message.split("\n")[0]) : "--copy works only on macOS";
