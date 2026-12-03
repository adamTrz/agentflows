import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { peer, RpcError } from "../src/runner/jsonrpc.ts";

/** A peer under test, with the other side driven by hand: `write` sends raw text, `sent` collects what the peer wrote. */
function wire(on?: Parameters<typeof peer>[2]) {
  const toPeer = new PassThrough();
  const fromPeer = new PassThrough();
  const sent: any[] = [];
  let buf = "";
  fromPeer.on("data", (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop()!;
    for (const l of lines) sent.push(JSON.parse(l));
  });
  const p = peer(toPeer, fromPeer, on);
  const write = (text: string) => toPeer.write(text);
  const next = async () => {
    for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 10));
    return sent.shift();
  };
  return { p, write, next, sent };
}

test("a response split across chunks resolves its request; a line that does not parse and an unknown id are skipped", async () => {
  const { p, write, next } = wire();
  const pending = p.request("ping", { a: 1 });
  const req = await next();
  assert.deepEqual(req, { jsonrpc: "2.0", id: 1, method: "ping", params: { a: 1 } });
  write("not json\n");
  write(JSON.stringify({ jsonrpc: "2.0", id: 99, result: "stray" }) + "\n");
  const response = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } });
  write(response.slice(0, 10));
  write(response.slice(10) + "\n");
  assert.deepEqual(await pending, { ok: true });
});

test("an error response rejects with an RpcError carrying the code and message", async () => {
  const { p, write, next } = wire();
  const pending = p.request("x");
  const { id } = await next();
  write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "boom" } }) + "\n");
  await assert.rejects(pending, (e) => e instanceof RpcError && e.code === -32000 && e.message === "boom");
});

test("requests from the other side: answered, RpcError keeps its code, other errors are -32603, no handler is -32601", async () => {
  const handled = wire({
    request: (method) => {
      if (method === "ok") return { fine: 1 };
      if (method === "refuse") throw new RpcError(-32601, "no such thing");
      throw new Error("broke");
    },
  });
  handled.write(['{"jsonrpc":"2.0","id":1,"method":"ok"}', '{"jsonrpc":"2.0","id":2,"method":"refuse"}', '{"jsonrpc":"2.0","id":3,"method":"other"}', ""].join("\n"));
  const answers = [await handled.next(), await handled.next(), await handled.next()].sort((a, b) => a.id - b.id);
  assert.deepEqual(answers, [
    { jsonrpc: "2.0", id: 1, result: { fine: 1 } },
    { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "no such thing" } },
    { jsonrpc: "2.0", id: 3, error: { code: -32603, message: "broke" } },
  ]);
  const bare = wire();
  bare.write('{"jsonrpc":"2.0","id":"a","method":"anything"}\n');
  assert.deepEqual((await bare.next()).error.code, -32601);
});

test("notifications reach the handler; fail rejects pending requests and every later one", async () => {
  const seen: unknown[] = [];
  const { p, write, next } = wire({ notification: (method, params) => seen.push([method, params]) });
  write('{"jsonrpc":"2.0","method":"note","params":{"n":1}}\n');
  const pending = p.request("slow");
  await next();
  p.fail(new Error("the agent exited"));
  await assert.rejects(pending, /the agent exited/);
  await assert.rejects(p.request("later"), /the agent exited/);
  assert.deepEqual(seen, [["note", { n: 1 }]]);
});
