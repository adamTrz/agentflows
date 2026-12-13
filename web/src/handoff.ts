// The run view's "Continue in <App>" dialog (#303): what serve's preview sends, and which app the dialog preselects.
// Plain logic with no Node imports, so the page and the CLI (src/cli.ts) share it.
import type { HandoffEntry, Origin, RunView, StartedFrom } from "../../src/model/run.ts";
import type { HandoffTarget, TargetState } from "../../src/handoff.ts";
import { visible } from "../../src/model/trust.ts";

// Lone surrogates (from a cut or a paste) can't be URL-encoded for Claude, and U+2028/U+2029 would start a new line in the
// receiving app, so both are written out like the trust prompt's hidden characters.
const BRIEF_HIDDEN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\u2028\u2029]/g;

/**
 * The brief as it is shown and sent: control and text-reordering characters written out as the trust prompt does (#288),
 * except newlines and tabs. A `\r\n` from an editor becomes `\n`. Applied when the brief is built, to text typed or pasted
 * into the dialog's box, and again by serve and the CLI on send, so what the box shows is what is sent.
 */
export const escapeBrief = (text: string) =>
  text
    .replace(/\r\n/g, "\n")
    .replace(BRIEF_HIDDEN, (c) => `\\u${c.charCodeAt(0).toString(16)}`)
    .split(/([\n\t])/)
    .map((part) => (part === "\n" || part === "\t" ? part : visible(part)))
    .join("");

/** What the run view knows about the hand-off it just made: the message the dialog showed, and the record's time (null when it couldn't be recorded). */
export type HandoffNote = { text: string; at: string | null };

export const APP_NAMES: Record<HandoffTarget, string> = { t3: "T3 Code", claude: "Claude", copilot: "GitHub Copilot" };

/** Where the page keeps the app last continued in, for a run started from the browser or the CLI. */
export const LAST_TARGET_KEY = "agentflows-handoff-target";

/** `GET /api/runs/<id>/handoff`: the brief as built from the run, each app's state and what its confirm says. */
export type HandoffPreview = {
  brief: string;
  /** Listed files that no longer exist, and items left out of the brief. */
  warnings: string[];
  targets: TargetState[];
  disclaimers: Record<HandoffTarget, string>;
  startedFrom: StartedFrom | null;
  /** The conversation the run's brief came from (#394), when its start named one; its app is preselected first (#397). */
  origin: Origin | null;
  /** The command that resumes that conversation, ready to copy (`resumeCommand`), or null. Flows never runs it. */
  resume: string | null;
  project: string;
  /** The longest brief Claude takes. */
  claudeLimit: number;
};

/**
 * `POST /api/runs/<id>/handoff`: the recorded hand-off (null when it could not be recorded), whether the brief went to the
 * clipboard, a notice when the launch took another path (T3 couldn't draft, or a long brief went to a file), and a warning
 * when the record could not be kept as it was.
 */
export type HandoffSent = { handoff: (HandoffEntry & { briefSha256: string }) | null; clipboard: boolean; notice?: string | null; warning: string | null };

/**
 * The app to preselect: the first of `preferred` that is available here, in order (the app of the conversation the run
 * came from, then the one it was started from, where a T3-engine run counts as T3), else the one used last, else the
 * first that is available. None when no app is.
 */
export function preselect(targets: Pick<TargetState, "target" | "available">[], preferred: readonly (HandoffTarget | null | undefined)[], lastUsed?: string | null): HandoffTarget | null {
  const ok = (t: string | null | undefined) => targets.find((s) => s.target === t && s.available)?.target;
  for (const t of preferred) {
    const hit = ok(t);
    if (hit) return hit;
  }
  return ok(lastUsed) ?? targets.find((s) => s.available)?.target ?? null;
}

/** Whether the run view offers "Continue in <App>": a top-level run that completed at one of its endings. */
export function canHandOff(view: Pick<RunView, "run">) {
  const { run } = view;
  const ending = (run.result as { ending?: unknown } | null)?.ending;
  return !run.parentRunId && run.status === "completed" && typeof ending === "string" && !!ending;
}
