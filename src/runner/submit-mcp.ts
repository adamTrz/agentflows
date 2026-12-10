// A stdio MCP server, one per agent step, with one tool: submit_output. Its input schema is the step's result schema,
// so the node's exits are an enum the agent sees. Every call is appended to the results file with its misfit, if any;
// the runner decides what counts. Usage: node submit-mcp.ts <schema.json> <results.jsonl>
import { appendFileSync, readFileSync } from "node:fs";
import { peer, RpcError } from "./jsonrpc.ts";

type JsonSchema = { type?: string; enum?: unknown[]; anyOf?: JsonSchema[]; properties?: Record<string, JsonSchema>; required?: string[] };

/** Unwraps a property's one-member anyOf, which is how Effect writes a single literal, so a one-exit node still shows an enum. */
export const toolSchema = (schema: JsonSchema): JsonSchema => ({
  ...schema,
  ...(schema.properties
    ? { properties: Object.fromEntries(Object.entries(schema.properties).map(([k, p]) => [k, p.anyOf?.length === 1 ? { ...p.anyOf[0] } : p])) }
    : {}),
});

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

/** Why `value` does not fit `schema`, or undefined. Checks type, enum, required and each property one level down. */
// shortcut: nested objects, patterns and unions (an optional number is an anyOf) pass here and the agent hears "Accepted."
// before the runner's decode rejects them and sends a correction; check them here once a shipped flow's result has one.
export function misfit(schema: JsonSchema, value: unknown, path = "input"): string | undefined {
  const type = typeOf(value);
  if (schema.type && schema.type !== type && !(schema.type === "number" && type === "integer")) return `${path} must be ${schema.type}, got ${type}`;
  if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`;
  if (type !== "object" || path !== "input") return undefined;
  const object = value as Record<string, unknown>;
  for (const key of schema.required ?? []) if (!(key in object)) return `${key} is required`;
  for (const [key, sub] of Object.entries(schema.properties ?? {})) {
    const m = key in object ? misfit(sub, object[key], key) : undefined;
    if (m) return m;
  }
  return undefined;
}

const TOOL = "submit_output";

/** The tools this server lists in `tools/list` for a step whose result schema is `schema`: the one place they are named. */
export function submitTools(schema: JsonSchema) {
  const exits = schema.properties?.exit?.enum;
  return [
    {
      name: TOOL,
      description: `Submit this step's result. Call it once when the work is done${exits ? `; exit is one of ${exits.join(", ")}` : ""}.`,
      inputSchema: schema,
    },
  ];
}

/** The name the runner gives this server in a session's `mcpServers`, and the tools it offers: the runner approves a permission request for these itself (#273). */
export const SUBMIT_SERVER = "agentflows";
export const SUBMIT_TOOLS: readonly string[] = submitTools({}).map((t) => t.name);

if (import.meta.main) {
  const [schemaFile, resultsFile] = process.argv.slice(2);
  const schema = toolSchema(JSON.parse(readFileSync(schemaFile, "utf8")));
  const tools = submitTools(schema);
  peer(process.stdin, process.stdout, {
    request: (method, params) => {
      if (method === "initialize")
        return { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: SUBMIT_SERVER, version: "1" } };
      if (method === "ping") return {};
      if (method === "tools/list") return { tools };
      if (method === "tools/call") {
        if (params?.name !== TOOL) throw new RpcError(-32602, `unknown tool ${params?.name}`);
        const output = params.arguments ?? {};
        const why = misfit(schema, output);
        appendFileSync(resultsFile, JSON.stringify(why ? { output, misfit: why } : { output }) + "\n");
        return { content: [{ type: "text", text: why ? `Not accepted: ${why}. Call ${TOOL} again with a corrected result.` : "Accepted." }], isError: !!why };
      }
      throw new RpcError(-32601, `method not found: ${method}`);
    },
  });
}
