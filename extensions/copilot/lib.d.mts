// Types for lib.mjs, for the tests in test/copilot-extension.test.ts. Keep in step with lib.mjs.

export class ActionError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export type Config = { port: number; cli: string[]; root: string | null; project: string | null };
export function readConfig(dir: string, env?: Record<string, string | undefined>): Config;

type Spawn = typeof import("node:child_process").spawn;
export type Serve = { url: string; started: boolean; token: string | null; pid?: number; log?: string };
export function tokenFileOf(config: Pick<Config, "root">): string;
export function readToken(config: Pick<Config, "root">): string | null;
export function ensureServe(config: Config, opts?: { cwd?: string; fetchImpl?: typeof fetch; spawn?: Spawn; waitMs?: number }): Promise<Serve>;

/** How a run starts: on real agents on serve's runner, or on scripted ones. agent and model are for runner only.
 * brief, when given, is sent with origin copilot-app. */
export type RunStart = { mode: "runner" | "sim"; agent?: string; model?: string; brief?: unknown };
export type Client = {
  listFlows(): Promise<any>;
  startRun(flowId: string, input: Record<string, string>, start: RunStart): Promise<{ runId: string }>;
  getRun(runId: string): Promise<any>;
  answer(runId: string, step: string, choice: string, reason?: string): Promise<unknown>;
  cancel(runId: string, reason: string): Promise<unknown>;
  readiness(flow: { id: string }): Promise<{ issues: unknown[] }>;
  saveFlow(flow: { id: string }, to: "personal" | "project"): Promise<any>;
};
export function httpClient(base: string, fetchImpl?: typeof fetch, token?: string | null): Client;

export function canvasUrl(base: string, at?: { runId?: string; flowId?: string }, token?: string | null): string;

export type Action = { name: string; description: string; inputSchema: object; run: (input: any, cwd?: string) => Promise<any> };
export type Connect = (cwd?: string) => Promise<Serve & { base: string; client: Client }>;
export function makeActions(connect: (cwd?: string) => Promise<{ client: Client; base: string }>): Action[];
export function makeConnector(config: Config, opts?: { fetchImpl?: typeof fetch; spawn?: Spawn }): Connect;
export function connectFrom(dir: string, opts?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; spawn?: Spawn }): Connect;

export type Problem = { code: string; message: string; configFile?: string };
export function errorPage(problem: Problem): string;
export type ErrorPages = { show(problem: Problem): Promise<string>; close(): Promise<void> };
export function makeErrorPages(): ErrorPages;
export type Opened = { url: string; title: string; status?: string };
export function makeOpener(connect: (cwd?: string) => Promise<{ client: Client; base: string; started: boolean; token: string | null }>, opts?: { configFile?: string; errorPages?: ErrorPages }): (input: unknown, cwd?: string) => Promise<Opened>;
