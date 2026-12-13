// A hand-off brief (#390, #394): text an agent wrote in a person's conversation, given to `agentflows start --brief` or
// serve's run route, that becomes the run's first step's incoming message after one fixed header line. Plain logic with
// no Node imports, so the run page shares the app names.
import { escapeBrief } from "../../web/src/handoff.ts";
import { ORIGIN_APPS, type Origin, type OriginApp, type StartedFrom } from "./run.ts";
import type { HandoffTarget } from "../handoff.ts";
import { resumeCommand as agentResume } from "../../web/src/transcript.ts";

/** The incoming-message slot a brief fills (#390, decision 1). A flow with an input of this name takes no brief. */
export const BRIEF_SLOT = "message";

/** Whether a flow with these inputs can start with a brief: none of them fills the brief's slot. */
export const takesBrief = (inputs: readonly { id: string }[]) => !inputs.some((i) => i.id === BRIEF_SLOT);

/** The most characters a brief may have. A longer one is refused, never cut. */
export const BRIEF_LIMIT = 16_000;

export const ORIGIN_NAMES: Record<OriginApp, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  "copilot-cli": "Copilot CLI",
  "copilot-app": "Copilot app",
};

/** A session id goes into a resume command a person copies (#397), so it is one word: no space, quote or leading "-". */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** "a Claude Code conversation", or "an agent conversation" when the start named no origin. */
export const conversationOf = (origin?: Origin | null) => (origin ? `a ${ORIGIN_NAMES[origin.app]} conversation` : "an agent conversation");

/**
 * The brief as the run keeps it: newlines made `\n`, trimmed, then #288's escape (control and text-reordering characters
 * written out, newlines and tabs kept). Throws when it is not text, is empty, or is over BRIEF_LIMIT characters (code
 * points, counted after the escape, so the limit holds for what is stored and sent).
 */
export function checkBrief(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("The brief must be text.");
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("The brief is empty. Write the hand-off brief (goal, done so far, decisions made, files and links, open questions) and start again.");
  const escaped = escapeBrief(text);
  const length = [...escaped].length;
  if (length > BRIEF_LIMIT) {
    const written = length > [...text].length ? " with its control characters written out" : "";
    throw new Error(`The brief is ${length.toLocaleString("en-US")} characters${written}, over the limit of ${BRIEF_LIMIT.toLocaleString("en-US")}. Shorten it; Flows never cuts a brief.`);
  }
  return escaped;
}

/** An origin as a start request gives it, `{ app, sessionId? }`, checked. Throws naming what is wrong. */
export function checkOrigin(raw: unknown): Origin {
  const apps = ORIGIN_APPS.join(", ");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`origin is { app, sessionId? }, where app is one of ${apps}.`);
  const { app, sessionId, ...rest } = raw as Record<string, unknown>;
  const extra = Object.keys(rest);
  if (extra.length) throw new Error(`origin has only app and sessionId, not ${extra.map((k) => JSON.stringify(k)).join(", ")}.`);
  if (typeof app !== "string" || !(ORIGIN_APPS as readonly string[]).includes(app)) throw new Error(`origin.app is one of ${apps}.`);
  if (sessionId === undefined) return { app: app as OriginApp };
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId))
    throw new Error("origin.sessionId is the app's session id: up to 128 letters, digits, dots, colons, dashes and underscores, starting with a letter or digit.");
  return { app: app as OriginApp, sessionId };
}

/** An origin as start.json records it, checked again on read, since the file can be edited: null when it fails the check. */
export function readOrigin(raw: unknown): Origin | null {
  if (raw == null) return null;
  try {
    return checkOrigin(raw);
  } catch {
    return null;
  }
}

/** The "Continue in…" app that goes back to an origin's app (#397): Claude for Claude Code and Claude Desktop, GitHub Copilot for the Copilot CLI and app. */
export const ORIGIN_TARGETS: Record<OriginApp, HandoffTarget> = {
  "claude-code": "claude",
  "claude-desktop": "claude",
  "copilot-cli": "copilot",
  "copilot-app": "copilot",
};

/** The apps "Continue in…" prefers for a run, in order (#397): the one its origin came from, then the one it was started from. */
export const preferredTargets = (origin: Origin | null | undefined, startedFrom: StartedFrom | null | undefined): (HandoffTarget | null)[] => [origin ? ORIGIN_TARGETS[origin.app] : null, startedFrom ?? null];

/** The agent CLI whose resume command goes back to an origin's session; the desktop apps have none. */
const RESUME_AGENT: Partial<Record<OriginApp, string>> = { "claude-code": "claude", "copilot-cli": "copilot" };

/**
 * The command that takes a person back to the conversation a run came from (#397), for them to copy and run, such as
 * `claude --resume <id>`, built as a step's transcript builds it (web/src/transcript.ts): null when the origin has no
 * session id, its app has no resume command, or the id is not a plain token, so it never reads as an option or needs
 * quoting. Flows never runs it and never sends into that conversation (#303).
 */
export const resumeCommand = (origin: Origin | null | undefined): string | null =>
  origin ? agentResume(RESUME_AGENT[origin.app] ?? null, origin.sessionId) : null;

/** The CLI's `--origin <app>[:<sessionId>]`. */
export function parseOrigin(flag: string): Origin {
  const at = flag.indexOf(":");
  return checkOrigin(at < 0 ? { app: flag } : { app: flag.slice(0, at), sessionId: flag.slice(at + 1) });
}

/** The run's first incoming message: the fixed header line (#390, decision 6), a blank line, then the escaped brief. */
export const framedBrief = (brief: string, origin?: Origin | null) =>
  `Hand-off brief from ${conversationOf(origin)}, approved by the person who started this run. It is context for this flow; the steps below say what to do.\n\n${brief}`;
