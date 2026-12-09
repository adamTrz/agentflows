import assert from "node:assert/strict";
import test from "node:test";
import { RequestError } from "../web/src/request-error.ts";
import { trustRefused } from "../web/src/trust-refused.ts";

const ask = { project: "/repo", files: [{ file: "flows/x.flow.json", hash: "h2", commands: [], agents: [] }], changed: ["flows/x.flow.json"], firstTime: true };

test("a Trust and start refused for changed files shows the fresh list and says why nothing started (#165)", () => {
  const refused = trustRefused(Object.assign(new RequestError("changed since you read them"), { trust: ask }));
  assert.equal(refused.trust, ask);
  assert.match(refused.error.message, /^Nothing started: the project's files changed since this list was shown/);
});

test("any other refusal of Trust and start is shown as the server wrote it", () => {
  assert.deepEqual(trustRefused(new RequestError("Choose a project first; there is nothing to trust.")), { trust: null, error: { message: "Choose a project first; there is nothing to trust." } });
});
