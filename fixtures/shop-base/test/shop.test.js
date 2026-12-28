import { test } from "node:test";
import assert from "node:assert/strict";
import { addLine, newCart, subtotal } from "../src/cart/cart.js";
import { newStock } from "../src/stock/stock.js";
import { placeOrder } from "../src/orders/order.js";
import { refundLine } from "../src/orders/refund.js";
import { receipt } from "../src/orders/receipt.js";
import { charge } from "../src/payments/charge.js";

test("adding the same product twice makes one line", () => {
  const cart = addLine(addLine(newCart(), "MUG-1"), "MUG-1", 2);
  assert.deepEqual(cart.lines.map((l) => l.qty), [3]);
  assert.equal(subtotal(cart), 3600);
});

test("placing an order reserves stock and a refund releases it", () => {
  const stock = newStock();
  const order = placeOrder("o-1", addLine(newCart(), "TEE-S", 2), stock);
  assert.equal(stock.available("TEE-S"), 10);
  const refund = refundLine(order, "TEE-S", stock);
  assert.equal(stock.available("TEE-S"), 12);
  assert.equal(refund.ref, order.ledger[0].ref);
});

test("a receipt lists every line", () => {
  assert.match(receipt(placeOrder("o-2", addLine(newCart(), "PEN-3", 2), newStock())), /2 x Pens, pack of 3 13\.00/);
});

test("a declined charge is retried", async () => {
  let calls = 0;
  const result = await charge("US", async () => (calls += 1) > 1, async () => {});
  assert.deepEqual(result, { ok: true, attempt: 2 });
});
