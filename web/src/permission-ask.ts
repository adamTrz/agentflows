// What a permission question says (#479): what the agent wants to do, the command, files or URL it names, and what an
// answer allows. Plain logic with no React, so the tests read it without a browser.
import type { PermissionDetails } from "../../src/model/permission.ts";

/** What the agent wants to do, by ACP tool kind. */
const ACTIONS: Record<string, string> = {
  read: "read a file",
  edit: "edit a file",
  delete: "delete a file",
  move: "move a file",
  search: "search files",
  execute: "run a command",
  fetch: "fetch a URL",
  think: "think",
  switch_mode: "switch its mode",
  other: "use a tool",
};

/** How long a target or the input shows before "Show all". */
export const TARGET_SHOWN = 600;
export const INPUT_SHOWN = 4000;

export type PermissionView = {
  /** "run a command", "read a file", …: what the agent wants to do. */
  action: string;
  /** The command, files, URL or MCP tool the request names, labelled; none when it names nothing. */
  target: { label: string; text: string } | null;
  /** What approving allows, and what denying does. */
  allows: string;
};

const files = (paths: string[]) => ({ label: paths.length === 1 ? "File" : "Files", text: paths.join("\n") });

/** The target the tool kind is about, or null when the call names none of it. */
function targetOf(kind: string, d: PermissionDetails): PermissionView["target"] {
  switch (kind) {
    case "execute":
      return d.command ? { label: "Command", text: d.command } : null;
    case "fetch":
      return d.url ? { label: "URL", text: d.url } : null;
    case "read":
    case "edit":
    case "delete":
    case "move":
      return d.paths?.length ? files(d.paths) : null;
    case "search":
      return d.pattern || d.paths?.length ? { label: "Search", text: [d.pattern ? `for ${d.pattern}` : "", d.paths?.length ? `in ${d.paths.join(", ")}` : ""].filter(Boolean).join("\n") } : null;
    default:
      return null;
  }
}

/** What each answer does, from the options the request offered; a request with no list (a simulated one) asks once per call. */
function allowsOf(offers: string[] | undefined, forStep: string): string {
  const has = (k: string) => !offers || offers.includes(k);
  const approve = has("allow_once")
    ? "Approve allows this one call only; the agent asks again for the next one."
    : has("allow_always")
      ? "Approve allows this call and the agent's later calls like it: the agent offered no way to allow only this one."
      : "Approve can't be given here: the agent offered no way to allow it, so approving cancels the step's turn.";
  const deny = has("reject_once")
    ? "Deny refuses it, and the agent goes on without it."
    : has("reject_always")
      ? "Deny refuses it and the agent's later calls like it, and the agent goes on without them."
      : "Deny cancels the step's turn: the agent offered no way to refuse only this call.";
  // Offered only with allow-once (offersOnce, src/model/permission.ts): the runner keeps it by answering allow-once each time.
  const step = has("allow_once") ? ` Approve for this step also lets the agent ${forStep} again without asking until the step ends.` : "";
  return `${approve}${step} ${deny}`;
}

export function permissionView(d: PermissionDetails): PermissionView {
  const kind = d.toolKind && ACTIONS[d.toolKind] ? d.toolKind : d.command ? "execute" : d.url ? "fetch" : "other";
  // The kind's own target first, so a file tool's sub-command never hides its file; then whatever the call names.
  const target =
    targetOf(kind, d) ??
    (d.mcp
      ? { label: "Tool", text: `${d.mcp.tool} on ${d.mcp.server}` }
      : d.command
        ? { label: "Command", text: d.command }
        : d.url
          ? { label: "URL", text: d.url }
          : d.paths?.length
            ? { label: "Path", text: d.paths.join("\n") }
            : null);
  // The same rule as sameKind (src/model/permission.ts), which the runner keeps "approve for this step" by.
  const forStep = d.mcp
    ? `use ${d.mcp.tool} on ${d.mcp.server}`
    : d.toolKind && d.toolKind !== "other"
      ? (ACTIONS[d.toolKind]?.replace(/ a /, " any ") ?? `make any "${d.toolKind}" call`)
      : `make this same call ("${d.title}")`;
  return { action: ACTIONS[kind], target, allows: allowsOf(d.offers, forStep) };
}

/** The first `limit` characters and whether more were left out. */
export const clip = (text: string, limit: number) => (text.length > limit ? { shown: text.slice(0, limit), cut: true } : { shown: text, cut: false });
