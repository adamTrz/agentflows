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

export function permissionView(d: PermissionDetails): PermissionView {
  const kind = d.toolKind && ACTIONS[d.toolKind] ? d.toolKind : d.command ? "execute" : d.url ? "fetch" : "other";
  const action = ACTIONS[kind];
  const target = d.command
    ? { label: "Command", text: d.command }
    : d.url
      ? { label: "URL", text: d.url }
      : d.paths?.length
        ? { label: d.paths.length === 1 ? "File" : "Files", text: d.paths.join("\n") }
        : d.mcp
          ? { label: "Tool", text: `${d.mcp.tool} on ${d.mcp.server}` }
          : null;
  return { action, target, allows: "Approve allows this one call only; the agent asks again for the next one. Deny refuses it, and the agent goes on without it." };
}

/** The first `limit` characters and whether more were left out. */
export const clip = (text: string, limit: number) => (text.length > limit ? { shown: text.slice(0, limit), cut: true } : { shown: text, cut: false });
