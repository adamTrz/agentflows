// Minimal stdio MCP server: one tool, submit_output, checked against an exit enum. Writes the accepted result to argv[2].
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [out, exitsCsv] = process.argv.slice(2);
const exits = exitsCsv.split(",");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const tool = {
  name: "submit_output",
  description: "Submit this step's result. Call it exactly once when done.",
  inputSchema: { type: "object", properties: { exit: { type: "string", enum: exits }, message: { type: "string" } }, required: ["exit", "message"] },
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "flows", version: "0" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [tool] } });
  else if (m.method === "tools/call") {
    const a = m.params.arguments ?? {};
    const misfit = !exits.includes(a.exit) ? `exit must be one of ${exits.join(", ")}` : typeof a.message !== "string" ? "message must be a string" : null;
    if (!misfit) writeFileSync(out, JSON.stringify(a));
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: misfit ?? "accepted" }], isError: !!misfit } });
  } else if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
});
