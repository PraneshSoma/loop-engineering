import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, mannWhitney } from "../tools/bench/compare.mjs";

const runs = (values) => values.map((v) => ({ usd: v, seconds: v }));

test("exact p-values match the known ones for five against five", () => {
  assert.equal(mannWhitney([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]).toFixed(4), "0.0079");
  assert.equal(mannWhitney([1, 2, 3], [1, 2, 3]), 1);
});

test("a finding needs two tasks that agree", () => {
  const low = [runs([6, 7, 8, 9, 10]), runs([1, 2, 3, 4, 5])];
  const same = [runs([1, 3, 5, 7, 9]), runs([2, 4, 6, 8, 10])];
  assert.equal(compare({ a: low, b: low, c: same }).findings.usd, "lower");
  assert.equal(compare({ a: low, b: same, c: same }).findings.usd, "no finding");
  assert.equal(compare({ a: low, b: [low[1], low[0]], c: same }).findings.usd, "no finding");
});
