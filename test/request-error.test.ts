import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../web/src/api.ts";
import { RequestError, refusal, shown, unreachable, unreadable } from "../web/src/request-error.ts";

// What a failed request shows (#259): a plain message up front, and the raw browser text only as the detail.

test("a dropped connection says the server could not be reached, with the browser's text as the detail", () => {
  assert.deepEqual(shown(unreachable(new TypeError("Failed to fetch"))), {
    message: "The Flows server could not be reached. Check that agentflows serve is still running, then try again.",
    detail: "Failed to fetch",
  });
});

test("an answer that isn't JSON says it could not be read, with the status and the parse error as the detail", () => {
  assert.deepEqual(shown(unreadable(502, "Bad Gateway", new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"))), {
    message: "The Flows server's answer could not be read. Try again; if it keeps happening, restart agentflows serve.",
    detail: "HTTP 502 Bad Gateway: Unexpected token '<', \"<html>\" is not valid JSON",
  });
});

test("the server's own refusal text is shown as is; a refusal without one says so, with the status as the detail", () => {
  assert.deepEqual(shown(refusal(409, "Conflict", "A built-in flow already uses that id.")), { message: "A built-in flow already uses that id." });
  assert.deepEqual(shown(refusal(500, "Internal Server Error", undefined)), { message: "The Flows server refused the request and did not say why.", detail: "HTTP 500 Internal Server Error" });
  assert.deepEqual(shown(refusal(500, "", "  ")), { message: "The Flows server refused the request and did not say why.", detail: "HTTP 500" });
});

test("any other error is shown as a plain message, with its text only as the detail", () => {
  assert.deepEqual(shown(new TypeError("Cannot read properties of undefined (reading 'x')")), { message: "Something went wrong. Try again.", detail: "Cannot read properties of undefined (reading 'x')" });
  assert.deepEqual(shown("boom"), { message: "Something went wrong. Try again.", detail: "boom" });
});

test("api calls throw only RequestErrors: no fetch, no JSON, a refusal, each mapped as above", async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const failWith = async (answer: () => Promise<Response>) => {
    globalThis.fetch = answer as typeof fetch;
    const e = await api.flows().then(
      () => assert.fail("expected a throw"),
      (e: unknown) => e,
    );
    assert.ok(e instanceof RequestError);
    return shown(e);
  };
  assert.deepEqual(await failWith(() => Promise.reject(new TypeError("Failed to fetch"))), shown(unreachable(new TypeError("Failed to fetch"))));
  const page = await failWith(async () => new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
  assert.equal(page.message, unreadable(0, "", null).message);
  assert.match(page.detail ?? "", /^HTTP 502 Bad Gateway: /);
  const refused = await failWith(async () => Response.json({ error: "No such project folder." }, { status: 400 }));
  assert.deepEqual(refused, { message: "No such project folder." });
});

test("the message a toast or tooltip shows alone is never the caught error's own text", () => {
  for (const e of [new TypeError("Failed to fetch"), new SyntaxError("Unexpected token '<'"), "Failed to fetch", unreachable(new TypeError("Failed to fetch")), unreadable(502, "Bad Gateway", new SyntaxError("Unexpected token '<'"))]) {
    const { message } = shown(e);
    assert.doesNotMatch(message, /Failed to fetch|Unexpected token/, String(e));
  }
});
