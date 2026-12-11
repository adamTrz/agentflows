// "Report a problem" (#337): the report agentflows pre-fills GitHub's issue form with (SPEC.md section 7.2). Plain logic
// with no Node imports, so the run view's pop-up (web/) can rebuild the link from edited text. What a run holds is read by
// src/report-facts.ts; this module scrubs it, assembles the form's fields and builds the link.

/** Reports always go here: agentflows and the flows it ships (#340, decision 1). */
export const REPORT_REPO = "adamTrz/agentflows";
const ISSUE_FORM = "bug-report.yml";
/** GitHub's new-issue links stop working at about 8k characters; the report keeps under this. */
export const URL_LIMIT = 8000;
/** The logs field's text when the logs don't fit in the link: the person pastes them from the clipboard. */
export const LOGS_COPIED = "Logs copied: paste them here";
/** The logs field's text when the logs don't fit in the link and weren't copied: they are in the printed report. */
export const LOGS_LEFT_OUT = "Logs left out (too long for the link): paste them from the report";

/**
 * Shown with every report, in the pop-up and by `agentflows report`: full paths and repo links are scrubbed, but a project
 * or repo name in other spellings isn't chased (#357), so it is the person's to check.
 */
export const CHECK_NAMES = "Check for your project or repo name before you submit.";
/**
 * GitHub issue forms can't pre-fill a dropdown (checked on the live form, by option text and by index), so the `kind`
 * parameter is ignored there; the kind goes as the first line of `what` instead, and the person picks it again.
 */
export const PICK_KIND_AGAIN = "Pick the kind again on GitHub; it can't be pre-filled.";

/** The issue form's `kind` options, as `.github/ISSUE_TEMPLATE/bug-report.yml` lists them. */
export const REPORT_KINDS = ["agentflows itself misbehaved", "a flow agentflows ships misbehaved", "the agent did something wrong"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
const SHIPPED_FLOW_KIND: ReportKind = "a flow agentflows ships misbehaved";
export const isReportKind = (v: unknown): v is ReportKind => REPORT_KINDS.includes(v as ReportKind);

/** The kinds a report may pick: a flow agentflows didn't ship can't be reported as a shipped flow that misbehaved. */
export const kindsFor = (shipped: boolean | null): ReportKind[] => REPORT_KINDS.filter((k) => shipped !== false || k !== SHIPPED_FLOW_KIND);

/** The report's items, in the order the form shows them; each can be turned off. `logs` is off unless asked for. */
export const REPORT_ITEMS = ["kind", "what", "version", "os", "engine", "agents", "flow", "step", "error", "skills", "logs"] as const;
export type ReportItem = (typeof REPORT_ITEMS)[number];
const ITEM_LABELS: Record<ReportItem, string> = {
  kind: "Kind",
  what: "What happened",
  version: "agentflows version",
  os: "OS",
  engine: "Engine",
  agents: "Agents and their versions",
  flow: "Flow id and version",
  step: "Failed step",
  error: "The error",
  skills: "Declared skills",
  logs: "Logs",
};
/** Which form field each item other than `kind` and `what` goes in; those two make the `what` field. */
const FIELD_OF: Record<Exclude<ReportItem, "kind" | "what">, "environment" | "flow" | "logs"> = {
  version: "environment",
  os: "environment",
  engine: "environment",
  agents: "environment",
  flow: "flow",
  step: "flow",
  error: "flow",
  skills: "flow",
  logs: "logs",
};

/**
 * What a run told the report builder, before scrubbing (src/report-facts.ts reads it). `run` is null for a general
 * report, which holds the version and OS only. Never the run's inputs, its prompts or a flow file.
 */
export type ReportFacts = {
  version: string;
  os: string;
  run: {
    engine: "runner" | "t3";
    /** Each agent the run used, with its version where the agent reported one. */
    agents: { id: string; version: string | null }[];
    flow: { id: string; version: number; shipped: boolean };
    failed: { step: string; kind: string } | null;
    error: string | null;
    skills: string[];
  } | null;
  /**
   * The opt-in logs, unscrubbed: the failed step's output, log.jsonl and runner.log, each its last 200 lines (at most
   * the last 256 KB of the file). That cut is on whole lines only, never inside one, so it can't split a secret: a 256 KB
   * window that starts inside a line drops that line, and one with no whole line left holds "[log line too long, left out]".
   * `buildReport` scrubs each log whole, then takes its last LOG_TAIL lines and cuts long ones.
   */
  logs: { title: string; text: string }[];
};

/** What the scrubber takes out, and what it puts in its place. */
export type ScrubContext = {
  /** The home folder, in every spelling it may appear in (`~`). */
  homes: string[];
  /** The run's project folder, in every spelling (`<project>`). Checked before `homes`, which usually contain it. */
  projects: string[];
  /**
   * The project's git repos: `owner` is the whole path before the name (`grp/sub` on GitLab, `org/proj/_git` on Azure).
   * The path and every link naming it become `<project>`.
   */
  repos: { owner: string; name: string }[];
  /**
   * Bare names of the project (its folder and repo name): `<project>`. A name with a `-`, `_`, `.`, digit or inner
   * capital goes as a whole word; a plain word ("build") only as a path segment. Names under 4 characters are kept.
   */
  names: string[];
  /** The OS user name, as a whole word (`<user>`). Names under 4 characters are kept. */
  users: string[];
  /** Exact secret values, such as serve's API token and secret-looking environment values (`<token>`). */
  secrets: string[];
  /** The run's input values (`<input>`). Values under 8 characters are kept. */
  inputs: string[];
};
export type ScrubCounts = { paths: number; names: number; users: number; inputs: number; tokens: number };
export const NO_SCRUB: ScrubContext = { homes: [], projects: [], repos: [], names: [], users: [], secrets: [], inputs: [] };
const zero = (): ScrubCounts => ({ paths: 0, names: 0, users: 0, inputs: 0, tokens: 0 });

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const longestFirst = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort((a, b) => b.length - a.length);

/**
 * The spellings a value takes in logs: as is; JSON-escaped (`\/`, doubled backslashes, and as JSON.stringify writes a
 * quote, a newline or a control character); URL-encoded as a component (`%2F`) and as a URI (`encodeURI`: slashes kept,
 * a space as `%20`); form-encoded as URLSearchParams writes it (`%2F` with a space as `+`); and with a space as `%20`,
 * `+` or a shell's `\ ` alone.
 */
function spellings(value: string): string[] {
  const forms = [value, value.replaceAll("\\", "\\\\"), value.replaceAll("/", "\\/"), value.replaceAll("\\", "\\\\").replaceAll("/", "\\/"), JSON.stringify(value).slice(1, -1), value.replaceAll("/", "%2F")];
  const encoded = (v: string) => {
    try {
      const forms = [encodeURIComponent(v), encodeURI(v)];
      return v.includes(" ") ? [...forms, ...forms.map((f) => f.replaceAll("%20", "+"))] : forms;
    } catch {
      return []; // a lone surrogate can't be encoded, so no log holds it encoded either
    }
  };
  if (value.includes(" ")) forms.push(value.replaceAll(" ", "%20"), value.replaceAll(" ", "+"), value.replaceAll(" ", "\\ "));
  return [...new Set([...forms, ...encoded(value)])];
}

/** A path without its trailing slashes; a path too short to be a folder of the person's ("/", "C:\") is left out. */
const cleanPath = (p: string) => {
  const t = p.trim().replace(/[\\/]+$/, "");
  return t.length >= 3 ? t : null;
};

/** Replaces every match (a string `to` may use `$1`), counting them. */
function swap(text: string, re: RegExp, to: string | ((m: string, ...g: string[]) => string), count: (n: number) => void) {
  count(text.match(re)?.length ?? 0);
  return text.replace(re, to as string);
}

/** Bits per character: random keys score about 4.5 and up, words and identifiers well under it. */
const entropy = (s: string) => {
  const seen = new Map<string, number>();
  for (const c of s) seen.set(c, (seen.get(c) ?? 0) + 1);
  return [...seen.values()].reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0);
};
/** Mixed case, a digit (not needed at 40 characters or more, where a random run may lack one) and high entropy. */
const looksRandom = (s: string) => /[A-Z]/.test(s) && /[a-z]/.test(s) && (s.length >= 40 || /[0-9]/.test(s)) && entropy(s) >= 4;

/**
 * Patterns of keys and tokens, each replaced in place. Order matters: specific prefixes before the generic shapes.
 * Every pattern starts at a fixed keyword or character and its repeats are bounded, so scrubbing stays linear on hostile
 * text (a leading `[A-Za-z0-9_.-]*` before a keyword backtracked cubically).
 */
const TOKEN_PATTERNS: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "<token>"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, "<token>"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "<token>"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "<token>"],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, "<token>"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "<token>"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "<token>"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<token>"],
  // A user name and password in a link: https://user:secret@host.
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/:@"'<>]{0,256}:(?!<token>@)[^\s/@"'<>]{1,512}@/gi, "$1<token>@"],
  // Cookie headers: the whole value.
  [/\b((?:set-)?cookie["']?\s{0,8}:\s{0,8})(?!<token>)[^\r\n"]+/gi, "$1<token>"],
  [/\b(Bearer|Basic)\s+(?!<token>)[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <token>"],
  [/\b(authorization["']?\s{0,8}[:=]\s{0,8}["']?)(?:token\s{1,8})?(?!<token>|Bearer\b|Basic\b)[^\s"',;]{8,}/gi, "$1<token>"],
  // Secret-named query parameters and settings: ?access_token=…, "api_key": "…", PASSWORD=….
  [/([?&#;])([A-Za-z0-9_.-]{1,64})=(?!<token>)([^&\s"'<>#]+)/g, (m, sep, name) => (/token|key|secret|password|passwd|pwd|auth|sig|signature|credential|^code$/i.test(name) ? `${sep}${name}=<token>` : m)],
  [/((?:token|api[_-]?key|secret|password|passwd|credential)[A-Za-z0-9_.-]{0,64}["']?\s{0,8}[:=]\s{0,8}["']?)(?!<token>)(?=[^\s"',;&]{0,512}[A-Za-z])([^\s"',;&]{8,})/gi, "$1<token>"],
  // Long hex: keys, digests and commit SHAs alike.
  [/(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g, "<token>"],
];
/** Long base64 or base64url runs that look random (mixed case and digits, high entropy). */
const BASE64ISH = /(?<![A-Za-z0-9_+\-/])[A-Za-z0-9_+\-/]{32,}={0,2}(?![A-Za-z0-9_+\-/=])/g;

/**
 * Scrubs one text: exact secret values first, then the run's input values, the project folder (before the home folder,
 * which usually holds it), the home folder, the project's repo links, `owner/name` and bare names, then anything that
 * looks like a key or token. Paths match in any case and in their JSON-escaped and URL-encoded spellings.
 */
export function scrubText(text: string, ctx: ScrubContext): { text: string; counts: ScrubCounts } {
  const counts = zero();
  const add = (k: keyof ScrubCounts) => (n: number) => (counts[k] += n);
  let out = text;

  const secrets = longestFirst(ctx.secrets.filter((s) => s.trim().length >= 8).flatMap(spellings));
  for (const s of secrets) out = swap(out, new RegExp(escapeRe(s), "gi"), "<token>", add("tokens"));

  const inputs = longestFirst(ctx.inputs.filter((s) => s.trim().length >= 8).flatMap((s) => spellings(s.trim())));
  for (const s of inputs) out = swap(out, new RegExp(escapeRe(s), "gi"), "<input>", add("inputs"));

  // A folder's path ends where a name would go on: "/Users/ada" never matches inside "/Users/adam".
  const pathRe = (paths: string[]) => {
    const all = longestFirst(paths.map(cleanPath).filter((p): p is string => !!p).flatMap(spellings));
    return all.length ? new RegExp(`(?:${all.map(escapeRe).join("|")})(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`, "gi") : null;
  };
  // The project as a path under the home folder may already be written with ~ (as agentflows prints it).
  const tilde = ctx.projects.flatMap((p) => ctx.homes.map(cleanPath).filter((h): h is string => !!h && p.toLowerCase().startsWith(`${h.toLowerCase()}/`)).map((h) => `~${p.slice(h.length)}`));
  const projects = pathRe([...ctx.projects, ...tilde]);
  if (projects) out = swap(out, projects, "<project>", add("paths"));
  const homes = pathRe(ctx.homes);
  if (homes) out = swap(out, homes, "~", add("paths"));

  const sep = "(?:\\/|\\\\\\/|%2F)";
  for (const { owner, name } of ctx.repos) {
    // Every segment of the path, so GitLab's grp/sub/repo or Azure's org/proj/_git/repo goes whole.
    const repo = [...owner.split("/").filter(Boolean), name].map(escapeRe).join(sep);
    // A link naming the repo (a PR, an issue, a file), whole: https://github.com/owner/name/pull/12 becomes <project>.
    // The same link URL-encoded as a whole (https%3A%2F%2Fgithub.com%2Fowner%2Fname...), as a query value carries it.
    out = swap(out, new RegExp(`\\b(?:https?|git|ssh)%3A%2F%2F[^\\s/"'<>&%]+%2F${repo}(?:\\.git)?(?:%2F[^\\s"'<>&]*)?`, "gi"), "<project>", add("names"));
    out = swap(out, new RegExp(`\\b(?:https?|git|ssh):(?:\\/\\/|\\\\\\/\\\\\\/)[^\\s/"'<>]+(?:\\/|\\\\\\/)${repo}(?:\\.git)?(?:[/\\\\#?][^\\s"'<>)\\]]*)?`, "gi"), "<project>", add("names"));
    out = swap(out, new RegExp(`(?<![A-Za-z0-9_.-])${repo}(?:\\.git)?(?![A-Za-z0-9_-])`, "gi"), "<project>", add("names"));
  }
  for (const name of longestFirst(ctx.names.filter((n) => n.length >= 4))) {
    // A name with a space may be written with %20 or +, as in a file:// link.
    const n = `(?:${longestFirst(name.includes(" ") ? [name, name.replaceAll(" ", "%20"), name.replaceAll(" ", "+")] : [name]).map(escapeRe).join("|")})`;
    // A distinctive name goes as a whole word; a plain word ("build") only as a path segment, so prose keeps it.
    const re = /[-_.0-9]|.[A-Z]/.test(name)
      ? `(?<![A-Za-z0-9_.-])${n}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`
      : `(?<=[\\\\/])${n}(?![A-Za-z0-9_.-])|(?<![A-Za-z0-9_.-])${n}(?=[\\\\/])`;
    out = swap(out, new RegExp(re, "gi"), "<project>", add("names"));
  }
  for (const user of longestFirst(ctx.users.filter((u) => u.length >= 4))) out = swap(out, new RegExp(`(?<![A-Za-z0-9_])${escapeRe(user)}(?![A-Za-z0-9_])`, "gi"), "<user>", add("users"));

  const before = out.match(/<token>/g)?.length ?? 0;
  for (const [re, to] of TOKEN_PATTERNS) out = swap(out, re, to, () => {});
  out = out.replace(BASE64ISH, (m) => {
    if (!m.includes("/")) return looksRandom(m) ? "<token>" : m;
    // With slashes it may be a path: blank its random-looking segments, or all of it when no segment reads as a word.
    const parts = m.split("/");
    if (looksRandom(m.replaceAll("/", "")) && !parts.some((p) => /^[A-Za-z][a-z.-]*$/.test(p))) return "<token>";
    return parts.map((p) => (p.length >= 32 && looksRandom(p) ? "<token>" : p)).join("/");
  });
  counts.tokens += (out.match(/<token>/g)?.length ?? 0) - before;
  return { text: out, counts };
}

/** Sums counts, e.g. over the items a report includes. */
export const addCounts = (all: ScrubCounts[]) => all.reduce((a, c) => ({ paths: a.paths + c.paths, names: a.names + c.names, users: a.users + c.users, inputs: a.inputs + c.inputs, tokens: a.tokens + c.tokens }), zero());

/** "3 paths, 1 token removed", or "Nothing scrubbed". */
export function scrubNote(c: ScrubCounts) {
  const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  const parts = [...n(c.paths, "path", "paths"), ...n(c.names, "repo or project name", "repo or project names"), ...n(c.users, "user name", "user names"), ...n(c.inputs, "input value", "input values"), ...n(c.tokens, "token", "tokens")];
  return parts.length ? `${parts.join(", ")} removed` : "Nothing scrubbed";
}

/**
 * One item of a report: its scrubbed text, whether it is in, and what scrubbing took out of it. `cut` is set when the text
 * came to more than TEXT_LIMIT once scrubbed (what happened, the error), so its end was cut and marked with CUT_MARK.
 */
export type ReportPart = { id: ReportItem; label: string; text: string; included: boolean; scrubbed: ScrubCounts; cut?: true };

/** The form's fields by id (SPEC.md 7.2), plus the issue's title. `checked` is never pre-filled. */
export type IssueFields = { title: string; kind: ReportKind | ""; what: string; environment: string; flow: string; logs: string };

/** Options for a report: the kind and description, and items turned on or off (everything but `logs` is on by default). */
export type ReportOptions = {
  kind?: ReportKind;
  what?: string;
  include?: Partial<Record<ReportItem, boolean>>;
  /** Whether the logs go to the clipboard when they don't fit in the link: the logs field then says LOGS_COPIED, else LOGS_LEFT_OUT. */
  logsCopied?: boolean;
};

export type Report = {
  /** The items, in form order; the pop-up shows one checkbox each. */
  parts: ReportPart[];
  kind: ReportKind;
  /** The kinds this report may pick (#340, decision 10). */
  kinds: ReportKind[];
  /** Whether the run's flow ships with agentflows; null for a general report. */
  shipped: boolean | null;
  fields: IssueFields;
  url: string;
  /** True when the logs didn't fit in the link: the logs field says LOGS_COPIED, and `logs` is for the clipboard. */
  logsLeftOut: boolean;
  /** True when a field was cut to keep the link under URL_LIMIT. */
  cut: boolean;
  /** The included logs, whole, for the clipboard. Empty when logs are off. */
  logs: string;
  scrubbed: ScrubCounts;
  scrubNote: string;
};

const TITLE_LIMIT = 80;
/** About this many lines from the end of each log go in the report. */
const LOG_TAIL = 50;
/** A log line longer than this many characters is cut (after scrubbing), so one huge line can't fill the report. */
const LINE_LIMIT = 400;
/** What happened and the error are kept to this many characters, after scrubbing... */
export const TEXT_LIMIT = 4000;
/** ...and cut to this many before it, to bound the scrubber's work; far enough out that a cut secret can't reach TEXT_LIMIT. */
const RAW_LIMIT = 20000;
/** What marks a text cut at its limit. */
export const CUT_MARK = " [cut]";
/** The first `n` characters by code point, so a surrogate pair is never split, marked when cut. */
const capped = (s: string, n: number) => {
  const chars = [...s];
  return chars.length > n ? `${chars.slice(0, n).join("")}${CUT_MARK}` : s;
};
/** capped(s, TEXT_LIMIT), noting `id` in `cut` when it cut. */
const cappedText = (id: ReportItem, s: string, cut: Set<ReportItem>) => {
  const out = capped(s, TEXT_LIMIT);
  if (out !== s) cut.add(id);
  return out;
};
/** The last LOG_TAIL lines of a (scrubbed) text, each cut at LINE_LIMIT characters by code point. */
const tailLines = (text: string) =>
  text
    .split("\n")
    .filter((l, i, all) => l.trim() || i < all.length - 1)
    .slice(-LOG_TAIL)
    .map((l) => capped(l, LINE_LIMIT))
    .join("\n")
    .trimEnd();
const cutTo = (s: string, n: number) => {
  const chars = [...s];
  return chars.length > n ? `${chars.slice(0, n - 3).join("").trimEnd()}...` : s;
};

/** The issue's title: the kind in brackets, then the first line of what happened, cut short. */
export function issueTitle(kind: ReportKind | "", what: string) {
  const first = what.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const head = kind ? `[${kind}] ` : "";
  return cutTo(`${head}${first || "Report a problem"}`, TITLE_LIMIT + head.length);
}

/**
 * The form's fields from a report's parts, honoring each part's `included`: `what` starts with the kind's line, since
 * GitHub can't pre-fill the dropdown (PICK_KIND_AGAIN); `environment` and `flow` are their items' lines; `logs` the included logs. The web
 * pop-up calls this after the person toggles an item or edits a text, then `issueUrl`.
 */
export function assembleFields(parts: Pick<ReportPart, "id" | "text" | "included">[], kind: ReportKind): IssueFields {
  const on = (id: ReportItem) => parts.find((p) => p.id === id && p.included && p.text.trim());
  const field = (f: "environment" | "flow" | "logs") =>
    REPORT_ITEMS.filter((id) => id !== "kind" && id !== "what" && FIELD_OF[id] === f)
      .map(on)
      .filter((p) => !!p)
      .map((p) => p!.text.trim())
      .join(f === "logs" ? "\n\n" : "\n");
  const withKind = on("kind") ? kind : "";
  const what = [withKind ? `Kind: ${withKind}` : "", on("what")?.text.trim() ?? ""].filter(Boolean).join("\n\n");
  return { title: issueTitle(withKind, on("what")?.text ?? ""), kind: withKind, what, environment: field("environment"), flow: field("flow"), logs: field("logs") };
}

const FIELD_ORDER = ["title", "kind", "what", "environment", "flow", "logs"] as const;
const linkOf = (f: IssueFields) =>
  `https://github.com/${REPORT_REPO}/issues/new?template=${ISSUE_FORM}` +
  FIELD_ORDER.filter((k) => f[k]).map((k) => `&${k}=${encodeURIComponent(f[k].toWellFormed())}`).join("");

/**
 * The pre-filled new-issue link for these fields. When it would pass URL_LIMIT, the logs leave the link first (the field
 * then says LOGS_COPIED when `logsCopied`, as the pop-up copies them, else LOGS_LEFT_OUT; `logsLeftOut` is set); if it still doesn't fit, `flow`, then `what`, then `environment` are
 * cut from the end. Edited text with a lone surrogate is made well-formed before it is encoded, so it never throws.
 */
export function issueUrl(fields: IssueFields, o: { logsCopied?: boolean } = {}): { url: string; fields: IssueFields; logsLeftOut: boolean; cut: boolean } {
  const limit = URL_LIMIT;
  let f = { ...fields };
  if (linkOf(f).length <= limit) return { url: linkOf(f), fields: f, logsLeftOut: false, cut: false };
  const logsLeftOut = !!f.logs;
  if (logsLeftOut) f = { ...f, logs: o.logsCopied ? LOGS_COPIED : LOGS_LEFT_OUT };
  let cut = false;
  const MARK = "\n[cut: too long for the link]";
  for (const k of ["flow", "what", "environment"] as const) {
    const whole = [...f[k]];
    // Halving search for the longest start of the field that fits: at most a few dozen links built.
    let lo = 0;
    let hi = whole.length;
    if (linkOf(f).length <= limit || !whole.length) continue;
    const withKeep = (n: number) => ({ ...f, [k]: n < whole.length ? `${whole.slice(0, n).join("").trimEnd()}${MARK}` : f[k] });
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (linkOf(withKeep(mid)).length <= limit) lo = mid;
      else hi = mid - 1;
    }
    f = withKeep(lo);
    cut = true;
  }
  return { url: linkOf(f), fields: f, logsLeftOut, cut };
}

/**
 * The items' texts from what the run told the builder, each value scrubbed by `sc` (which counts per item); the words
 * agentflows puts around them are its own and left as they are. An item with nothing to say is left out.
 */
function itemTexts(facts: ReportFacts, kind: ReportKind, what: string, sc: (id: ReportItem, text: string) => string, cut: Set<ReportItem>): Partial<Record<ReportItem, string>> {
  const r = facts.run;
  // The kind is one of the form's own options and the version agentflows' own: nothing to scrub there.
  const t: Partial<Record<ReportItem, string>> = { kind, what: cappedText("what", sc("what", capped(what, RAW_LIMIT)), cut), version: `agentflows ${facts.version}`, os: `OS: ${sc("os", facts.os)}` };
  if (r) {
    t.engine = `Engine: ${r.engine === "t3" ? "T3 Code" : "Flows runner"}`;
    t.agents = `Agents: ${r.agents.length ? r.agents.map((a) => sc("agents", a.version ? `${a.id} ${a.version}` : a.id)).join(", ") : "not recorded"}`;
    t.flow = `Flow: ${sc("flow", r.flow.id)} v${r.flow.version} (${r.flow.shipped ? "ships with agentflows" : "not shipped with agentflows"})`;
    if (r.failed) t.step = `Failed step: ${sc("step", r.failed.step)} (${sc("step", r.failed.kind)})`;
    if (r.error) t.error = `Error: ${cappedText("error", sc("error", capped(r.error, RAW_LIMIT)), cut)}`;
    t.skills = `Declared skills: ${r.skills.length ? r.skills.map((k) => sc("skills", k)).join(", ") : "none"}`;
  }
  // Scrubbed whole, then cut: a cut first could leave the start of a token or a home path behind.
  if (facts.logs.length) t.logs = facts.logs.map((l) => `--- ${sc("logs", l.title)} ---\n${tailLines(sc("logs", l.text))}`).join("\n\n");
  return t;
}

/**
 * The report: each item scrubbed, the fields assembled from the included items, and the link. A general report (`facts.run`
 * null) holds the kind, what happened, the version and the OS. `opts.include` turns items on or off; logs are off
 * unless it turns them on. A kind the report can't pick (a shipped-flow kind for a flow agentflows didn't ship) throws.
 */
export function buildReport(facts: ReportFacts, ctx: ScrubContext, opts: ReportOptions = {}): Report {
  const shipped = facts.run ? facts.run.flow.shipped : null;
  const kinds = kindsFor(shipped);
  const kind = opts.kind ?? kinds[0];
  if (!kinds.includes(kind)) throw Object.assign(new Error(`"${kind}" isn't a kind this report can pick: the run's flow didn't ship with agentflows. Pick one of: ${kinds.join("; ")}.`), { status: 400 });
  const counts = new Map<ReportItem, ScrubCounts>();
  const sc = (id: ReportItem, text: string) => {
    const r = scrubText(text, ctx);
    counts.set(id, addCounts([counts.get(id) ?? zero(), r.counts]));
    return r.text;
  };
  const cut = new Set<ReportItem>();
  const texts = itemTexts(facts, kind, opts.what ?? "", sc, cut);
  const parts: ReportPart[] = REPORT_ITEMS.filter((id) => texts[id] !== undefined).map((id) => ({ id, label: ITEM_LABELS[id], text: texts[id]!, included: opts.include?.[id] ?? id !== "logs", scrubbed: counts.get(id) ?? zero(), ...(cut.has(id) ? { cut: true as const } : {}) }));
  const fields = assembleFields(parts, kind);
  const linked = issueUrl(fields, { logsCopied: opts.logsCopied });
  const scrubbed = addCounts(parts.filter((p) => p.included).map((p) => p.scrubbed));
  return { parts, kind, kinds, shipped, fields: linked.fields, url: linked.url, logsLeftOut: linked.logsLeftOut, cut: linked.cut, logs: fields.logs, scrubbed, scrubNote: scrubNote(scrubbed) };
}

/** The report as the CLI prints it: each field under its heading, then what was scrubbed. */
export function reportText(r: Report) {
  const f = r.fields;
  const block = (head: string, body: string) => (body ? [`## ${head}`, body, ""] : []);
  return [
    `Title: ${f.title}`,
    "",
    ...block("What happened", f.what),
    ...block("Environment", f.environment),
    ...block("Flow", f.flow),
    ...block("Logs", r.logsLeftOut ? r.logs : f.logs),
    `Scrubbed: ${r.scrubNote}.`,
  ].join("\n");
}
