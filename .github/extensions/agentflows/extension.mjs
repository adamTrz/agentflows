// agentflows canvas for the GitHub Copilot app: the live run canvas and editor next to the chat, and actions the
// agent calls to list, launch, follow, answer, cancel, check and edit flows. Runs go to the agentflows runner
// through `agentflows serve`, never to this chat's agent. The app resolves the SDK import to its bundled copy;
// see package.json for the version this was tested against.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError, canvasUrl, makeActions, makeConnector, readConfig } from "./lib.mjs";

const connect = makeConnector(readConfig(dirname(fileURLToPath(import.meta.url))));
const asCanvasError = (e) => (e instanceof ActionError ? new CanvasError(e.code, e.message) : new CanvasError("failed", e?.message ?? String(e)));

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
      const { base, started } = await connect(ctx.session?.workingDirectory);
      const input = ctx.input && typeof ctx.input === "object" ? ctx.input : {};
      return { url: canvasUrl(base, input), title: input.runId ? `Run ${input.runId}` : input.flowId ? `Flow ${input.flowId}` : "Agentflows", status: started ? "Started agentflows serve" : undefined };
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
