import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.js";

const lines = [{ sku: "mug", unitCents: 2500, qty: 4 }];
const percent = { type: "percent", value: 10 };
const fixed = { type: "fixed", cents: 2000 };

test("no coupons", () => {
  assert.equal(cartTotal({ lines }), 10_000);
});

test("percentage then fixed", () => {
  assert.equal(cartTotal({ lines, coupons: [percent, fixed] }), 7000);
});

test("fixed then percentage gives the same total", () => {
  assert.equal(cartTotal({ lines, coupons: [fixed, percent] }), 7000);
});

test("a total never goes below zero", () => {
  assert.equal(cartTotal({ lines, coupons: [{ type: "fixed", cents: 99_999 }] }), 0);
});
