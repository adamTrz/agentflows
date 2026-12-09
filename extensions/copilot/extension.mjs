// agentflows canvas for the GitHub Copilot app: the live run canvas and editor next to the chat, and actions the
// agent calls to list, launch, follow, answer, cancel, check and edit flows. Runs go to the agentflows runner
// through `agentflows serve`, never to this chat's agent. The app resolves the SDK import to its bundled copy;
// see package.json for the version this was tested against.

import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError, connectFrom, makeActions, makeOpener } from "./lib.mjs";

// Config is read on first use, and again after a failed start, so a broken or missing config.json is reported to
// the agent, and on the canvas as an error page, instead of failing the load (#78).
const dir = dirname(fileURLToPath(import.meta.url));
const connect = connectFrom(dir);
const open = makeOpener(connect, { configFile: join(dir, "config.json") });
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
      return await open(ctx.input, ctx.session?.workingDirectory);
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
