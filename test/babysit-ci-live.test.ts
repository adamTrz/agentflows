import assert from "node:assert/strict";
import test from "node:test";

// Throwaway: fails on purpose for the babysit-ci live check (#281). This PR is closed unmerged.
const add = (a: number, b: number) => a + b;

test("add sums its two numbers", () => {
  assert.equal(add(2, 3), 5);
});
