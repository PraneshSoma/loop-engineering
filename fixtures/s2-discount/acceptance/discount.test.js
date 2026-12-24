import { test } from "node:test";
import assert from "node:assert/strict";
import { total } from "./total.mjs";

const lines = [{ sku: "mug", unitCents: 2500, qty: 4 }];
const percent = { type: "percent", value: 10 };
const fixed = { type: "fixed", cents: 2000 };

test("coupon order does not change the total", () => {
  assert.equal(total({ lines, coupons: [percent, fixed] }), 7000);
  assert.equal(total({ lines, coupons: [fixed, percent] }), 7000);
});

test("a percentage coupon leaves gift cards at full price", () => {
  const cart = { lines: [...lines, { sku: "gift", unitCents: 5000, qty: 1, giftCard: true }], coupons: [percent] };
  assert.equal(total(cart), 14_000);
});
