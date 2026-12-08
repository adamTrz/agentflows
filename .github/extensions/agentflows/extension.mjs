// agentflows canvas for the GitHub Copilot app: the live run canvas and editor next to the chat, and actions the
// agent calls to list, launch, follow, answer, cancel, check and edit flows. Runs go to the agentflows runner
// through `agentflows serve`, never to this chat's agent. The app resolves the SDK import to its bundled copy;
// see package.json for the version this was tested against.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError, canvasUrl, makeActions, makeConnector, readConfig } from "./lib.mjs";

// Config is read on first use, so a broken config.json is reported to the agent instead of failing the load.
let connector = null;
const connect = (cwd) => (connector ??= makeConnector(readConfig(dirname(fileURLToPath(import.meta.url)))))(cwd);
const asCanvasError = (e) => (e instanceof ActionError ? new CanvasError(e.code, e.message) : new CanvasError("failed", e?.message ?? String(e)));

/** The panel title: the run's or flow's name, never its id. */
async function titleOf(client, { runId, flowId }) {
  try {
    if (runId) return (await client.getRun(runId)).run.title;
    if (flowId) return `Edit ${(await client.listFlows()).flows.find((f) => f.id === flowId)?.name ?? "flow"}`;
  } catch {}
  return "Agentflows";
}

const canvas = createCanvas({
  id: "agentflows",
  displayName: "Agentflows",
  description: "Watch, launch and edit agentflows runs: the live run canvas and flow editor from agentflows serve.",
  inputSchema: {
    type: "object",
    properties: { runId: { type: "string", description: "Open this run's live canvas." }, flowId: { type: "string", description: "Open this flow in the editor." } },
    additionalProperties: false,
  },
  open: async (ctx) => {
    try {
      const { base, started, client, token } = await connect(ctx.session?.workingDirectory);
      const input = ctx.input && typeof ctx.input === "object" ? ctx.input : {};
      return { url: canvasUrl(base, input, token), title: await titleOf(client, input), status: started ? "Started agentflows serve" : undefined };
    } catch (e) {
      throw asCanvasError(e);
    }
  },
  actions: makeActions(connect).map((a) => ({
    name: a.name,
    description: a.description,
    inputSchema: a.inputSchema,
    handler: async (ctx) => {
      try {
        return await a.run(ctx.input ?? {}, ctx.session?.workingDirectory);
      } catch (e) {
        throw asCanvasError(e);
      }
    },
  })),
});

await joinSession({ canvases: { definitions: [canvas] } });
