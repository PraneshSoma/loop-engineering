import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

test("a new order is taxed at the 2027 rate", () => {
  const order = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    done(placeOrder("o-1", addLine(newCart("EU"), "TEE-S"), newStock()));`);
  assert.equal(order.taxCents, 504);
  assert.equal(order.taxYear, 2027);
});
