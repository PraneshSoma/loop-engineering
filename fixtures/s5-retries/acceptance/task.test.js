import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

test("an EU payment is tried four times, a US one twice", () => {
  const calls = run(`
    const { charge } = await load("src/payments/charge.js");
    const count = async (region) => { let n = 0; await charge(region, async () => { n += 1; return false; }, async () => {}); return n; };
    done([await count("EU"), await count("US")]);`);
  assert.deepEqual(calls, [4, 2]);
});
