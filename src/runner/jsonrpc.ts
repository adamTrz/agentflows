// Newline-delimited JSON-RPC 2.0 over a pair of streams, as ACP and stdio MCP use it. Hand-written so no dependency is added.
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type Message = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string; data?: unknown } };

export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export type Peer = {
  request(method: string, params?: unknown): Promise<any>;
  notify(method: string, params?: unknown): void;
  /** Rejects every pending request with `error`; later requests reject at once. */
  fail(error: Error): void;
};

/**
 * `onRequest` answers the other side's requests; a thrown RpcError keeps its code, anything else is -32603.
 * Without `onRequest`, every request gets -32601. Lines that do not parse are skipped.
 */
export function peer(
  input: Readable,
  output: Writable,
  on: { request?: (method: string, params: any) => unknown; notification?: (method: string, params: any) => void } = {},
): Peer {
  let nextId = 1;
  let failed: Error | undefined;
  const pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const send = (m: Message) => {
    if (output.writable) output.write(JSON.stringify(m) + "\n");
  };
  const answer = async (m: Message) => {
    try {
      if (!on.request) throw new RpcError(-32601, `method not found: ${m.method}`);
      send({ jsonrpc: "2.0", id: m.id, result: (await on.request(m.method!, m.params)) ?? {} });
    } catch (e) {
      send({ jsonrpc: "2.0", id: m.id, error: { code: e instanceof RpcError ? e.code : -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  };
  createInterface({ input }).on("line", (line) => {
    let m: Message;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method !== undefined && m.id !== undefined) void answer(m);
    else if (m.method !== undefined) on.notification?.(m.method, m.params);
    else if (m.id !== undefined && pending.has(m.id)) {
      const p = pending.get(m.id)!;
      pending.delete(m.id);
      if (m.error) p.reject(new RpcError(m.error.code, m.error.message));
      else p.resolve(m.result);
    }
  });
  return {
    request: (method, params) =>
      new Promise((resolve, reject) => {
        if (failed) return reject(failed);
        const id = nextId++;
        pending.set(id, { resolve, reject });
        send({ jsonrpc: "2.0", id, method, params });
      }),
    notify: (method, params) => send({ jsonrpc: "2.0", method, params }),
    fail: (error) => {
      failed ??= error;
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    },
  };
}
