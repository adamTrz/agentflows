// The trust prompt's shape and text (#165), shared by the CLI, the server and the page; no Node imports, so the page can load it.
import type { RuntimeMode } from "./flow.ts";

/**
 * One project file as the trust prompt lists it: where it is (under `.agentflows/`), its hash, the commands it runs, and
 * its agent steps set to `full-access` (#288), which may run anything without asking.
 */
export type TrustFile = { file: string; hash: string; commands: { node: string; command: string }[]; agents: { node: string; mode: RuntimeMode }[] };

/** What the user is asked to trust: every flow and sim file of the project, and which of them are new or changed since the last trust. */
export type TrustAsk = { project: string; files: TrustFile[]; changed: string[]; firstTime: boolean };

// C0 and C1 controls and DEL (a `\r` or an ANSI escape can erase a line and print another over it), and the characters
// that reorder text (bidi embeddings, overrides and isolates, and the marks). Built from code points so this file shows none.
const HIDDEN = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]`, "gu");
const ESCAPES: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

/** Repo text as the trust prompt shows it: every control or reordering character written out (`\r`, `\x1b`, `\u202e`), so a flow cannot change what the prompt shows. */
export const visible = (text: string) =>
  text.replace(HIDDEN, (c) => ESCAPES[c] ?? (c.charCodeAt(0) < 0x100 ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));

// What the listed steps can do, said once for both headlines; the full-access clause only when a full-access step is listed.
const risk = (ask: TrustAsk) =>
  `Their command steps run on your machine, even in a simulated run${ask.files.some((f) => f.agents.length > 0) ? ", and agent steps set to full-access may run anything without asking" : ""}.`;

export function trustHeadline(ask: TrustAsk) {
  const what = ask.firstTime
    ? `${ask.project} has flows or sims in .agentflows/ that you have not trusted yet.`
    : `Flows or sims in ${ask.project}/.agentflows changed since you trusted them (${ask.changed.map(visible).join(", ")}).`;
  return `${what} ${risk(ask)}`;
}

/** The ask as the CLI prints it: each file, marked when new or changed, with its command steps and full-access agent steps. */
export function trustText(ask: TrustAsk) {
  const lines = [trustHeadline(ask), ""];
  for (const f of ask.files) {
    lines.push(`  .agentflows/${visible(f.file)}${ask.changed.includes(f.file) && !ask.firstTime ? " (new or changed)" : ""}`);
    for (const c of f.commands) lines.push(`    command "${visible(c.node)}": ${visible(c.command)}`);
    for (const a of f.agents) lines.push(`    agent "${visible(a.node)}": ${visible(a.mode)}`);
  }
  return lines.join("\n");
}

/** The hashes an ask showed, as `trustProject` takes them. */
export const hashesOf = (ask: TrustAsk) => Object.fromEntries(ask.files.map((f) => [f.file, f.hash]));
