// The agentflows canvas extension without the Copilot SDK: config, starting or reusing `agentflows serve`, the
// HTTP client the actions go through, and the actions themselves. It also holds the canvas's open() (makeOpener):
// the panel title, and the error page it shows from a 127.0.0.1 server of its own when serve can't start (#78).
// extension.mjs wires these into createCanvas and joinSession; the tests drive them against a stand-in `agentflows`.

import { spawn as spawnChild } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";

/** An action failure the agent can act on; extension.mjs turns it into a CanvasError. */
export class ActionError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Where serve listens and how to start it: env vars win over config.json beside the extension, then defaults.
 * AGENTFLOWS_CLI is a JSON array (`["/path/node", "/path/cli.ts"]`) or a space-separated command.
 */
export function readConfig(dir, env = process.env) {
  const file = join(dir, "config.json");
  let saved = {};
  if (existsSync(file)) {
    try {
      saved = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new ActionError("bad_config", `${file} is not valid JSON: ${e.message}`);
    }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new ActionError("bad_config", `${file} must hold one JSON object, like {"cli": [...], "port": 4747}.`);
    for (const key of ["root", "project"])
      if (saved[key] != null && (typeof saved[key] !== "string" || !saved[key].trim())) throw new ActionError("bad_config", `${file}: "${key}" must be a folder path.`);
  }
  // A relative folder in config.json is relative to the extension, not to whichever session starts serve.
  const folder = (v) => (v ? (isAbsolute(v) ? v : resolve(dir, v)) : null);
  const command = (v, from) => {
    if (Array.isArray(v)) {
      if (!v.length || v.some((p) => typeof p !== "string" || !p)) throw new ActionError("bad_config", `${from} must list the command and its arguments as non-empty strings, like ["/path/node", "/path/cli.ts"].`);
      return v;
    }
    if (typeof v !== "string" || !v.trim()) return null;
    if (!v.trim().startsWith("[")) return v.trim().split(/\s+/);
    try {
      return command(JSON.parse(v), from);
    } catch (e) {
      if (e instanceof ActionError) throw e;
      throw new ActionError("bad_config", `AGENTFLOWS_CLI starts with [ but is not a JSON array: ${e.message}`);
    }
  };
  const port = Number(env.AGENTFLOWS_PORT ?? saved.port ?? 4747);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ActionError("bad_config", `The agentflows port must be a number from 1 to 65535, not ${JSON.stringify(env.AGENTFLOWS_PORT ?? saved.port)}.`);
  return {
    port,
    cli: command(env.AGENTFLOWS_CLI, "AGENTFLOWS_CLI") ?? command(saved.cli, `${file}: "cli"`) ?? ["agentflows"],
    root: env.AGENTFLOWS_HOME || folder(saved.root),
    project: folder(saved.project),
  };
}

/** Where serve writes its API token (#130): `server.token` in its data folder. Keep in step with src/token.ts. */
export const tokenFileOf = (config) => join(config.root ?? join(homedir(), ".agentflows"), "server.token");

/** The token serve last wrote, read on each connect since every serve start makes a new one; null when there is none. */
export function readToken(config) {
  const file = tokenFileOf(config);
  return existsSync(file) ? readFileSync(file, "utf8").trim() || null : null;
}

const authorized = (token) => (token ? { authorization: `Bearer ${token}` } : {});

/** True when `base` answers like `agentflows serve` does; "refused" when it is serve but refuses the token. */
async function isServe(base, fetchImpl, token) {
  try {
    const res = await fetchImpl(`${base}/api/settings`, { headers: authorized(token), signal: AbortSignal.timeout(2000) });
    const body = await res.json();
    if (res.status === 401 && body?.auth === "token") return "refused";
    if (!res.ok) return "other";
    return body && typeof body === "object" && "workflowsDir" in body && "projects" in body ? "serve" : "other";
  } catch (e) {
    // Nothing listening is a refused connection; a non-JSON answer is something else on the port; no answer in
    // time is a hung or busy process, which a second serve could not bind past either.
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return "busy";
    return e instanceof SyntaxError ? "other" : "none";
  }
}

/**
 * serve's doctor and the agent adapters (`#!/usr/bin/env node`) run the first `node` on PATH, which in the app is
 * often an older default than the Node `cli` names (#270). When cli[0] is a node executable (an absolute path
 * named `node`), its directory goes first, so they run that one. Any other cli[0] leaves PATH as it is: a wrapper's
 * folder may hold an older `node`.
 */
function childEnv(bin) {
  const env = process.env;
  if (!isAbsolute(bin) || basename(bin) !== "node") return env;
  return { ...env, PATH: [dirname(bin), env.PATH].filter(Boolean).join(delimiter) };
}

/**
 * Reuses the serve already on the port, else starts one detached, so it outlives extension reloads.
 * @returns {Promise<{ url: string, started: boolean, token: string | null, pid?: number, log?: string }>}
 */
export async function ensureServe(config, { cwd, fetchImpl = fetch, spawn = spawnChild, waitMs = 20000 } = {}) {
  const url = `http://127.0.0.1:${config.port}`;
  const refused = () =>
    new ActionError("token_refused", `agentflows serve on port ${config.port} refused the API token in ${tokenFileOf(config)}. Either it serves another data folder, so set root in config.json or AGENTFLOWS_HOME to the one it uses, or another serve on the same folder wrote a newer token; stop the extra serves and try again.`);
  const token = readToken(config);
  const found = await isServe(url, fetchImpl, token);
  if (found === "serve") return { url, started: false, token };
  if (found === "refused") throw refused();
  if (found === "busy") throw new ActionError("port_busy", `Something on port ${config.port} accepts connections but did not answer within 2s. If it is a stuck agentflows serve, stop it and try again; or set another port in config.json or AGENTFLOWS_PORT.`);
  if (found === "other") throw new ActionError("port_taken", `Port ${config.port} is in use by something that is not agentflows serve. Stop it, or set another port in config.json or AGENTFLOWS_PORT.`);
  const [bin, ...pre] = config.cli;
  const args = [...pre, "serve", "--port", String(config.port), ...(config.root ? ["--root", config.root] : []), ...(config.project ? ["--project", config.project] : [])];
  const log = join(tmpdir(), `agentflows-serve-${config.port}.log`);
  const out = openSync(log, "a");
  let failed = null;
  let child;
  try {
    child = spawn(bin, args, { cwd: cwd && existsSync(cwd) ? cwd : undefined, detached: true, stdio: ["ignore", out, out], env: childEnv(bin) });
  } finally {
    closeSync(out);
  }
  child.on("error", (e) => (failed = e));
  child.on("exit", (code) => (failed ??= new Error(`it exited with code ${code}`)));
  child.unref();
  for (const until = Date.now() + waitMs; Date.now() < until; ) {
    if (failed) break;
    // serve writes its token once the port is bound, so it is read again on each try.
    const fresh = readToken(config);
    if ((await isServe(url, fetchImpl, fresh)) === "serve") return { url, started: true, token: fresh, pid: child.pid, log };
    await new Promise((r) => setTimeout(r, 200));
  }
  // Another window may have started serve at the same moment; ours then exits on the taken port.
  const lastToken = readToken(config);
  const last = await isServe(url, fetchImpl, lastToken);
  if (last === "serve") return { url, started: false, token: lastToken };
  if (last === "refused") throw refused();
  // Detached, the child leads its own process group: signal the group, so a wrapper's real serve goes too.
  if (!failed) {
    try {
      process.kill(-child.pid);
    } catch {
      child.kill();
    }
  }
  // ENOENT is the usual first-run failure: no config.json, and a Dock-launched app has no `agentflows` on its PATH (#78).
  const missing = failed?.code === "ENOENT" ? ` \`${bin}\` was not found: the Copilot app doesn't see your shell's PATH, so give the full command, like ["/path/to/node", "/path/to/agentflows"].` : "";
  throw new ActionError("serve_failed", `Could not start agentflows serve with \`${[bin, ...args].join(" ")}\`${failed ? `: ${failed.message}` : ` within ${waitMs / 1000}s`}.${missing} See ${log}. Set the command in config.json ("cli") or AGENTFLOWS_CLI.`);
}

/**
 * The transport seam: every action reaches agentflows through these calls, serve's HTTP routes. A start with mode
 * "runner" runs on real agents on serve's runner; "sim" runs scripted agents. Cancel is one route for both.
 */
export function httpClient(base, fetchImpl = fetch, token = null) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${base}${path}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...authorized(token) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new ActionError("bad_response", `agentflows answered ${method} ${path} with something that is not JSON (status ${res.status}).`);
    }
    if (!res.ok) {
      const issues = Array.isArray(data.issues) && data.issues.length ? ` ${data.issues.map((i) => i.message).join("; ")}` : "";
      throw new ActionError(res.status === 404 ? "not_found" : "rejected", `${data.error ?? `agentflows answered ${res.status}`}${issues}`);
    }
    return data;
  };
  const id = (s) => encodeURIComponent(s);
  return {
    listFlows: () => call("GET", "/api/flows"),
    // startedFrom tags the run as started from the Copilot app, so its "Continue in <App>" dialog preselects Copilot (#303).
    // A brief goes with origin copilot-app (#395), so the run page says it was started from a Copilot app conversation.
    startRun: (flowId, input, { mode, agent, model, brief }) =>
      call("POST", `/api/flows/${id(flowId)}/runs`, {
        mode,
        input,
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(brief !== undefined ? { brief, origin: { app: "copilot-app" } } : {}),
        startedFrom: "copilot",
      }),
    getRun: (runId) => call("GET", `/api/runs/${id(runId)}`),
    answer: (runId, step, choice, reason) => call("POST", `/api/runs/${id(runId)}/answer`, { step, choice, reason }),
    cancel: (runId, reason) => call("POST", `/api/runs/${id(runId)}/cancel`, { reason }),
    readiness: (flow) => call("POST", `/api/flows/${id(flow.id)}/readiness`, flow),
    saveFlow: (flow, to) => call("PUT", `/api/flows/${id(flow.id)}?to=${to}`, flow),
  };
}

/**
 * The canvas page for a run, a flow, or the home list. With `token`, the page takes it from the link (#130); the canvas
 * panel gets that, while the URLs actions return to the agent leave it out, so the token stays out of the chat.
 */
export function canvasUrl(base, { runId, flowId } = {}, token = null) {
  const route = runId ? `#/run/${encodeURIComponent(runId)}` : flowId ? `#/flow/${encodeURIComponent(flowId)}` : "";
  if (!token) return `${base}/${route}`;
  return route ? `${base}/${route}?token=${token}` : `${base}/#token=${token}`;
}

const choiceOf = (c) => (typeof c === "string" ? { value: c } : c);
/** The Human steps of a run that wait for an answer. */
const openQuestions = (detail) =>
  detail.steps
    .filter((s) => s.kind === "ask" && s.status === "running")
    .map((s) => ({ step: s.name, title: s.request?.title ?? s.name, message: s.request?.data?.message ?? null, choices: (s.request?.choices ?? []).map(choiceOf) }));

const need = (input, key) => {
  const v = input?.[key];
  if (typeof v !== "string" || !v.trim()) throw new ActionError("bad_input", `The action needs ${key}, and it was missing or empty.`);
  return v.trim();
};

const summarizeFlow = (flow, source) => ({
  id: flow.id,
  name: flow.name,
  version: flow.version,
  source,
  description: flow.description ?? null,
  inputs: (flow.inputs ?? []).map((i) => ({ id: i.id, required: i.required === true, default: i.default ?? null, description: i.description ?? null })),
});

/** An optional agent or model name for a runner start; serve checks it against the agent config. */
const optionalName = (input, key) => {
  const v = input?.[key];
  if (v === undefined || v === null || v === "") return undefined;
  // Keep this regex in step with NAME in src/server/server.ts; the extension imports nothing from src/ (SPEC 7.4).
  if (typeof v !== "string" || !/^[^\s\p{Cc}-][^\s\p{Cc}]*$/u.test(v)) throw new ActionError("bad_input", `${key} is a name such as claude, with no spaces, that does not start with "-".`);
  return v;
};

/** The fixed sections of a hand-off brief (#390, decision 5). */
const BRIEF_SECTIONS = ["Goal", "Done so far", "Decisions made", "Files and links", "Open questions"];
/** The most characters serve takes in a brief; keep in step with BRIEF_LIMIT in src/model/brief.ts (SPEC 7.4: no import). */
const BRIEF_LIMIT = (16_000).toLocaleString("en-US");

const FLOW_ID = /^[a-z0-9-]+$/;
const checkFlowId = (id) => {
  if (typeof id !== "string" || !FLOW_ID.test(id)) throw new ActionError("bad_input", `The flow id ${JSON.stringify(id ?? null)} is not allowed: flow ids use lowercase letters, digits and dashes.`);
};

const flowSchema = { type: "object", description: "A whole flow in the agentflows/v1 format, as list_flows returns it with flowId.", required: ["id"] };

/**
 * The canvas actions. `connect` returns the client and base URL, starting serve on first use.
 * @param {(cwd?: string) => Promise<{ client: ReturnType<typeof httpClient>, base: string }>} connect
 */
export function makeActions(connect) {
  const runView = async (client, base, runId) => {
    const d = await client.getRun(runId);
    return {
      runId: d.run.runId,
      flowId: d.flowId,
      title: d.run.title,
      status: d.run.status,
      detail: d.run.detail,
      result: d.run.result,
      source: d.source,
      agents: d.agents ?? [],
      steps: d.steps.map((s) => ({ name: s.name, kind: s.kind, status: s.status, detail: s.detail })),
      questions: openQuestions(d),
      children: d.children ?? [],
      canvasUrl: canvasUrl(base, { runId: d.run.runId }),
    };
  };
  /** @type {{ name: string, description: string, inputSchema: object, run: (input: any, cwd?: string) => Promise<unknown> }[]} */
  const actions = [
    {
      name: "list_flows",
      description: "List the flows agentflows can run, with their inputs. Give flowId to get that flow's whole definition, for edit_flow.",
      inputSchema: { type: "object", properties: { flowId: { type: "string", description: "Return this flow's full JSON instead of the list." } }, additionalProperties: false },
      run: async (input, cwd) => {
        const { client } = await connect(cwd);
        const lib = await client.listFlows();
        if (input?.flowId) {
          const flow = lib.flows.find((f) => f.id === input.flowId);
          if (!flow) throw new ActionError("not_found", `No flow "${input.flowId}". Flows: ${lib.flows.map((f) => f.id).join(", ")}.`);
          return { flow, source: lib.sources[flow.id] };
        }
        return { flows: lib.flows.map((f) => summarizeFlow(f, lib.sources[f.id])), invalid: (lib.invalid ?? []).map((f) => ({ file: f.file, source: f.source, issues: f.issues })) };
      },
    },
    {
      name: "launch_flow",
      description: [
        "Start a run of a flow on the agentflows runner (not in this chat). By default it runs on real agents (Claude, Copilot), which spend tokens; mode sim runs scripted agents instead. Returns the run id and its canvas URL; follow it with get_run.",
        "To hand this conversation's work to a run, give a brief: the run's first agent step gets it as its incoming message.",
        `Write it in these sections: ${BRIEF_SECTIONS.join(", ")}. Only what the run needs, at most ${BRIEF_LIMIT} characters; agentflows refuses a longer or empty brief and says why, and never cuts one.`,
        "Before you call this action, propose the flow, its inputs and the brief in the chat, then wait for the person's yes. Never launch without it.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          flowId: { type: "string" },
          input: { type: "object", additionalProperties: { type: "string" }, description: "Flow inputs by id, as list_flows shows them." },
          mode: { type: "string", enum: ["runner", "sim"], description: "runner (default): real agents on the agentflows runner. sim: scripted agents, for trying a flow out." },
          agent: { type: "string", description: "runner only: run every step on this agent, such as claude or copilot. Left out, each step uses the agent its model resolves to." },
          model: { type: "string", description: "runner only, and only with agent: run every step on this model of that agent." },
          brief: {
            type: "string",
            description: `The hand-off brief, in Markdown with these sections: ${BRIEF_SECTIONS.join(", ")}. Shown to the person in the chat, and approved by them, before this call. At most ${BRIEF_LIMIT} characters.`,
          },
        },
        required: ["flowId"],
        additionalProperties: false,
      },
      run: async (input, cwd) => {
        const flowId = need(input, "flowId");
        const mode = input.mode ?? "runner";
        if (mode !== "runner" && mode !== "sim") throw new ActionError("bad_input", `mode is "runner" (real agents) or "sim" (scripted agents), not ${JSON.stringify(mode)}.`);
        const agent = optionalName(input, "agent");
        const model = optionalName(input, "model");
        if (mode === "sim" && (agent || model)) {
          const named = agent && model ? "agent and model are" : agent ? "agent is" : "model is";
          throw new ActionError("bad_input", `${named} only for mode "runner"; a sim run uses the flow's scripted agents.`);
        }
        if (model && !agent) throw new ActionError("bad_input", "model needs agent too, because it sets the model of every step on that agent. Say which agent, such as claude or copilot.");
        const { client, base } = await connect(cwd);
        // serve checks the brief (empty, too long, a flow with a message input) and its refusal reaches the agent as is.
        const brief = input.brief ?? undefined;
        const { runId } = await client.startRun(flowId, input.input ?? {}, { mode, agent, model, brief });
        return { runId, mode, canvasUrl: canvasUrl(base, { runId }) };
      },
    },
    {
      name: "get_run",
      description: "A run's status, its steps, and the questions it waits on (answer them with answer_human).",
      inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
      run: async (input, cwd) => {
        const { client, base } = await connect(cwd);
        return runView(client, base, need(input, "runId"));
      },
    },
    {
      name: "answer_human",
      description: "Answer a run's Human step with one of its choices. step may be left out when the run waits on one question only.",
      inputSchema: {
        type: "object",
        properties: { runId: { type: "string" }, step: { type: "string" }, choice: { type: "string" }, reason: { type: "string", description: "Required by choices marked requireReason." } },
        required: ["runId", "choice"],
        additionalProperties: false,
      },
      run: async (input, cwd) => {
        const { client, base } = await connect(cwd);
        const runId = need(input, "runId");
        const choice = need(input, "choice");
        const view = await runView(client, base, runId);
        const asked = input.step ? view.questions.find((q) => q.step === input.step) : view.questions.length === 1 ? view.questions[0] : null;
        if (!asked)
          throw new ActionError(
            "no_question",
            view.questions.length
              ? `Run ${runId} waits on ${view.questions.length} questions; say which step: ${view.questions.map((q) => q.step).join(", ")}.`
              : `Run ${runId} is not waiting on ${input.step ? `step "${input.step}"` : "a question"} (status ${view.status}).`,
          );
        const picked = asked.choices.find((c) => c.value === choice);
        if (asked.choices.length && !picked) throw new ActionError("bad_input", `"${choice}" is not a choice of "${asked.title}". Choices: ${asked.choices.map((c) => c.value).join(", ")}.`);
        if (picked?.requireReason && !input.reason?.trim()) throw new ActionError("bad_input", `"${choice}" needs a reason.`);
        await client.answer(runId, asked.step, choice, input.reason);
        return { ok: true, runId, step: asked.step, choice };
      },
    },
    {
      name: "cancel_run",
      description: "Cancel a run that is still going, on real agents or sim. The runner stops the run's agents, then marks it cancelled; follow it with get_run.",
      inputSchema: { type: "object", properties: { runId: { type: "string" }, reason: { type: "string" } }, required: ["runId"], additionalProperties: false },
      run: async (input, cwd) => {
        const { client } = await connect(cwd);
        const runId = need(input, "runId");
        await client.cancel(runId, input.reason?.trim() || "Cancelled from the Copilot canvas.");
        return { ok: true, runId };
      },
    },
    {
      name: "validate_flow",
      description: "Check whether a flow is ready to run: a saved flow by flowId, or a draft flow JSON before saving it.",
      inputSchema: { type: "object", properties: { flowId: { type: "string" }, flow: flowSchema }, additionalProperties: false },
      run: async (input, cwd) => {
        const { client } = await connect(cwd);
        let flow = input?.flow;
        if (!flow) {
          const id = need(input, "flowId");
          flow = (await client.listFlows()).flows.find((f) => f.id === id);
          if (!flow) throw new ActionError("not_found", `No flow "${id}".`);
        }
        checkFlowId(flow.id);
        const { issues } = await client.readiness(flow);
        return { flowId: flow.id, ready: issues.length === 0, issues };
      },
    },
    {
      name: "edit_flow",
      description: "Save a whole flow JSON (get it with list_flows and flowId, change it, send it back). to: personal (your data folder) or project (the repo's .agentflows/flows). The canvas shows it on reload.",
      inputSchema: { type: "object", properties: { flow: flowSchema, to: { type: "string", enum: ["personal", "project"] } }, required: ["flow", "to"], additionalProperties: false },
      run: async (input, cwd) => {
        const { client, base } = await connect(cwd);
        if (!input?.flow || typeof input.flow.id !== "string") throw new ActionError("bad_input", "Give the whole flow, with its id.");
        checkFlowId(input.flow.id);
        if (input.to !== "personal" && input.to !== "project") throw new ActionError("bad_input", 'Say where to save it: to "personal" or "project".');
        const out = await client.saveFlow(input.flow, input.to);
        return { flowId: input.flow.id, file: out.file, source: out.source, issues: out.issues ?? [], canvasUrl: canvasUrl(base, { flowId: input.flow.id }) };
      },
    },
  ];
  return actions;
}

// shortcut: one serve per port for every session, started in the folder of the session that needed it first; a
// session in another repo reuses it, so edit_flow to "project" saves into that first repo. Pass the session's
// project per call if people use the canvas across repos.
/**
 * Finds serve, or starts it, on each use, so a serve that stopped is started again. Calls that overlap share
 * one start, so two first actions do not race two serves for the port.
 */
export function makeConnector(config, { fetchImpl = fetch, spawn } = {}) {
  let starting = null;
  return async (cwd) => {
    starting ??= ensureServe(config, { cwd, fetchImpl, spawn }).finally(() => (starting = null));
    const s = await starting;
    return { ...s, base: s.url, client: httpClient(s.url, fetchImpl, s.token) };
  };
}

/**
 * The extension's connect: config.json in `dir` is read on first use, and read again after a failed start, so
 * fixing it and opening the canvas again works without reloading extensions.
 */
export function connectFrom(dir, { env = process.env, fetchImpl = fetch, spawn } = {}) {
  let connector = null;
  return async (cwd) => {
    try {
      connector ??= makeConnector(readConfig(dir, env), { fetchImpl, spawn });
      return await connector(cwd);
    } catch (e) {
      connector = null;
      throw e;
    }
  };
}

/** The panel title: the run's or flow's name, never its id. */
async function titleOf(client, { runId, flowId }) {
  try {
    if (runId) return (await client.getRun(runId)).run.title;
    if (flowId) return `Edit ${(await client.listFlows()).flows.find((f) => f.id === flowId)?.name ?? "flow"}`;
  } catch {}
  return "Agentflows";
}

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** What to do next for each failure code, after the message itself, which already names what failed. */
const nextSteps = (code, configFile) => {
  const file = configFile ? `<code>${escapeHtml(configFile)}</code>` : "<code>config.json</code> in the extension's folder";
  if (code === "serve_failed")
    return [
      `Tell the extension how to start <code>agentflows serve</code>: put the full command in ${file}, like <code>{ "cli": ["/path/to/node", "/path/to/agentflows"] }</code>, or set <code>AGENTFLOWS_CLI</code>. The Copilot app doesn't see your shell's PATH.`,
      "In a checkout of agentflows, <code>scripts/copilot-canvas-check.sh</code> writes that file for you.",
    ];
  if (code === "bad_config") return [`Fix ${file}, or the <code>AGENTFLOWS_*</code> variable the message names.`];
  return [`Do what the message says. Settings live in ${file}.`];
};

/** The page the canvas shows when serve can't be reached or started. */
export function errorPage({ code, message, configFile }) {
  const steps = [...nextSteps(code, configFile), "Then open the Agentflows canvas again. The extension reads its config again after a failed start."];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agentflows couldn't start</title>
<style>
  :root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #ffffff; --box: #f6f8fa; --bad: #cf222e; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #9198a1; --bg: #0d1117; --box: #161b22; --bad: #ff7b72; } }
  body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 18px; margin: 0 0 12px; color: var(--bad); }
  pre { white-space: pre-wrap; word-break: break-word; background: var(--box); padding: 12px; border-radius: 6px; margin: 0 0 16px; }
  code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
  .code { color: var(--muted); font-size: 12px; }
</style></head>
<body><main>
<h1>Agentflows couldn't start</h1>
<pre id="message">${escapeHtml(message)}</pre>
<h2 style="font-size:14px;margin:0 0 4px">What to do</h2>
<ol>${steps.map((s) => `<li>${s}</li>`).join("")}</ol>
<p class="code">Error code: <code>${escapeHtml(code)}</code></p>
</main></body></html>
`;
}

/**
 * Error pages on a 127.0.0.1 port of the extension's own, the same kind of URL the canvas shows serve on, so a
 * failed open shows what to fix instead of a blank panel (#78). The server starts on first use and does not keep
 * the extension's process alive.
 */
export function makeErrorPages() {
  const pages = new Map();
  let n = 0;
  let listening = null;
  const server = createServer((req, res) => {
    const id = (req.url ?? "/").slice(1).split(/[?#]/)[0];
    const page = pages.get(id);
    // Moved to the back on each view, so the cap drops the page seen longest ago, not one a panel shows now.
    if (page) {
      pages.delete(id);
      pages.set(id, page);
    }
    res.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page ?? errorPage({ code: "expired", message: "This error page has expired. Open the Agentflows canvas again." }));
  });
  server.unref();
  return {
    /** @param {{ code: string, message: string, configFile?: string }} problem */
    show: async (problem) => {
      listening ??= new Promise((ok, fail) => {
        server.once("error", fail);
        server.listen(0, "127.0.0.1", () => ok(server.address().port));
      }).catch((e) => {
        listening = null;
        throw e;
      });
      const port = await listening;
      const id = String(++n);
      pages.set(id, errorPage(problem));
      if (pages.size > 20) pages.delete(pages.keys().next().value);
      return `http://127.0.0.1:${port}/${id}`;
    },
    close: () => new Promise((done) => (server.listening ? server.close(() => done()) : done())),
  };
}

/**
 * The canvas's open(): serve's page for a run, a flow or the home list. When serve can't be reached or started (no
 * config.json, a wrong command, a taken port), it opens an error page that says what to fix instead (#78), and the
 * status says the same to the agent. Only when that page can't be served either does it throw.
 */
export function makeOpener(connect, { configFile, errorPages = makeErrorPages() } = {}) {
  return async (input, cwd) => {
    const at = input && typeof input === "object" ? input : {};
    let s;
    try {
      s = await connect(cwd);
    } catch (e) {
      const problem = { code: e instanceof ActionError ? e.code : "failed", message: e?.message ?? String(e), configFile };
      let url;
      try {
        url = await errorPages.show(problem);
      } catch {
        throw e;
      }
      return { url, title: "Agentflows: not started", status: `Agentflows couldn't start: ${problem.message}` };
    }
    return { url: canvasUrl(s.base, at, s.token), title: await titleOf(s.client, at), status: s.started ? "Started agentflows serve" : undefined };
  };
}
