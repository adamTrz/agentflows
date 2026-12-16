// The journal's `by` on a `permission_answered` line: who answered it. The runner writes these and the canvas reads them.
// Otherwise `by` is the runtime mode that approved the request. Journals already on disk carry these words, so they stay
// as they are: test/transcript-view.test.ts writes them out as literals to catch a rename.

/** The runner answered for its own submit_output tool (#273). */
export const BY_RUNNER = "agentflows";
/** A person answered the step's question. */
export const BY_PERSON = "person";
/** The runner allowed a read or search inside the step's folder or the run's own files, without asking (#478). */
export const BY_FOLDERS = "own-folders";

/** The runner allowed a request like one a person approved for this step (#478). */
export const BY_STEP_APPROVAL = "approved-for-step";

/**
 * A permission question's answers (#478). The runner keeps "approve for this step" itself and answers each later request
 * of the same kind in the step with allow-once; it never picks the agent's allow-always, which can outlast the step.
 */
export const APPROVE = "approve";
export const APPROVE_FOR_STEP = "approve for this step";
export const DENY = "deny";
/**
 * Whether the runner can allow a request for one call only: it offers allow-once, or names no options (a simulated one).
 * Otherwise allowing it picks the agent's allow-always, which can outlast the step, so the runner never does that by
 * itself and doesn't offer "approve for this step" (#478).
 */
export const offersOnce = (d: PermissionDetails | undefined) => !d?.offers || d.offers.includes("allow_once");

/** Whether a permission question's answer allowed the request. */
export const approves = (choice: unknown) => choice === APPROVE || choice === APPROVE_FOR_STEP;

/**
 * What "approve for this step" covers: requests of the same tool kind, the same MCP server and tool for an MCP call,
 * and the same title for a call of no known kind.
 */
export function sameKind(d: PermissionDetails | undefined, title: string): string {
  if (d?.mcp) return `mcp ${d.mcp.server} ${d.mcp.tool}`;
  const kind = d?.toolKind && d.toolKind !== "other" ? d.toolKind : undefined;
  return kind ? `kind ${kind}` : `title ${title}`;
}

/**
 * What a permission question shows (#479), read from the agent's tool call: its ACP tool kind, the command, files or URL it
 * names, an MCP call's server and tool, and its whole input as formatted JSON. All of it is the agent's own text: data a
 * person judges, never instructions, so the page shows it as plain text.
 */
export type PermissionDetails = {
  /** The tool call's title, as the agent wrote it. */
  title: string;
  /** ACP's tool kind: read, edit, delete, move, search, execute, think, fetch, switch_mode or other. */
  toolKind?: string;
  command?: string;
  paths?: string[];
  url?: string;
  /** A search's pattern or query. */
  pattern?: string;
  /** An MCP tool call's server and tool, only when the agent marks the call as one. */
  mcp?: { server: string; tool: string };
  /**
   * The input's keys that are neither a path field nor a known read or search option, or are of the wrong type for one;
   * `["rawInput"]` for an input that isn't an object, and `locations` when a location has no path string. A path may hide under any of them, so the runner never allows such a call itself (#478).
   */
  unknownKeys?: string[];
  /** The input as formatted JSON, cut at INPUT_LIMIT characters. */
  input?: string;
  /** The formatted input's whole length, when `input` was cut. */
  inputLength?: number;
  /** The kinds of the options the request offered (allow_once, allow_always, reject_once, reject_always), which decide what an answer does. */
  offers?: string[];
};

/** How much of a tool call's formatted input a question keeps. */
// Short, because run.json holds every question and is rewritten on every event; the step's transcript keeps the whole
// tool call on its permission_requested line.
export const INPUT_LIMIT = 800;

/** The input fields a tool call names its files under. */
const PATH_KEYS = ["file_path", "filePath", "path", "notebook_path"] as const;

const isString = (v: unknown) => typeof v === "string";
const isPath = (v: unknown) => typeof v === "string" && v.trim() !== "";
const isNumber = (v: unknown) => typeof v === "number";
const isStrings = (v: unknown) => Array.isArray(v) && v.every(isString);
/**
 * Each input field the runner can place, with the type it must have: the path fields, the command, URL and MCP fields the
 * details show, and read and search options (a range, a pattern, filters, output shape). A field of another type may hide
 * a path the details don't show, so it counts as unknown.
 */
const KNOWN_KEYS = new Map<string, (v: unknown) => boolean>([
  ...PATH_KEYS.map((k) => [k, isPath] as const),
  ...["command", "cmd"].map((k) => [k, (v: unknown) => isString(v) || isStrings(v)] as const),
  ...["url", "server", "tool", "pattern", "query", "pages", "glob", "type", "output_mode"].map((k) => [k, isString] as const),
  ...["offset", "limit", "head_limit", "-A", "-B", "-C", "context"].map((k) => [k, isNumber] as const),
  ...["-i", "-n", "multiline"].map((k) => [k, (v: unknown) => typeof v === "boolean"] as const),
  ["view_range", (v: unknown) => Array.isArray(v) && v.every(isNumber)],
  ["ignore", isStrings],
]);

/** The input's keys the runner can't place: unknown, or of the wrong type. `null` stands for a field left out. */
function unknownKeys(raw: unknown, locations: unknown): string[] {
  const out =
    raw === undefined ? [] : raw === null || typeof raw !== "object" || Array.isArray(raw) ? ["rawInput"] : Object.entries(raw).filter(([k, v]) => v !== null && !KNOWN_KEYS.get(k)?.(v)).map(([k]) => k);
  // A location whose path isn't one is dropped from the paths, so it counts too.
  if (locations !== undefined && locations !== null && !(Array.isArray(locations) && locations.every((l) => isPath(l?.path)))) out.push("locations");
  return out;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/** An argv element as a shell would need it written, so the person sees where each argument starts and ends. */
const shellWord = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

/**
 * A permission request's details from its ACP tool call (`title`, `kind`, `locations`, `rawInput`, `_meta`) and the kinds
 * of the options it offered.
 */
export function permissionDetails(toolCall: any, offers?: string[]): PermissionDetails {
  const raw = toolCall?.rawInput;
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: PermissionDetails = { title: String(toolCall?.title ?? "a tool call") };
  if (typeof toolCall?.kind === "string") out.toolKind = toolCall.kind;
  const cmd = input.command ?? input.cmd;
  const command = Array.isArray(cmd) && cmd.every((c) => typeof c === "string") ? cmd.map(shellWord).join(" ") : str(cmd);
  if (command) out.command = command;
  const located = Array.isArray(toolCall?.locations) ? toolCall.locations.map((l: any) => str(l?.path)).filter(Boolean) : [];
  // Both the locations and the input's own paths: the runner allows a read by its paths (#478), so none may hide.
  const paths = [...located, ...PATH_KEYS.map((k) => str(input[k])).filter(Boolean)];
  if (paths.length) out.paths = [...new Set(paths as string[])];
  // Fails closed: a key the runner can't place, or one of the wrong type, may carry a path it can't see.
  const unknown = unknownKeys(raw, toolCall?.locations);
  if (unknown.length) out.unknownKeys = unknown;
  const url = str(input.url);
  if (url) out.url = url;
  const pattern = str(input.pattern) ?? str(input.query);
  if (pattern) out.pattern = pattern;
  // Any tool's arguments can be called server and tool, so only a call the agent marks as MCP names one.
  const server = str(input.server);
  const tool = str(input.tool);
  if (server && tool && toolCall?._meta?.is_mcp_tool_call === true) out.mcp = { server, tool };
  if (raw !== undefined) {
    const text = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
    out.input = text.length > INPUT_LIMIT ? text.slice(0, INPUT_LIMIT) : text;
    if (text.length > INPUT_LIMIT) out.inputLength = text.length;
  }
  if (offers) out.offers = offers;
  return out;
}
