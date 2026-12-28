import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

test("mixed-case SKUs share one cart line and one stock level", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const stock = newStock();
    const order = placeOrder("o-1", addLine(addLine(newCart(), "mug-1"), "MUG-1", 2), stock);
    done({ qty: order.lines.map((l) => l.qty), left: stock.available("Mug-1"), goods: order.goodsCents });`);
  assert.deepEqual(result, { qty: [3], left: 37, goods: 3600 });
});

test("a line can be refunded in any case", () => {
  const cents = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { refundLine } = await load("src/orders/refund.js");
    const stock = newStock();
    done(refundLine(placeOrder("o-2", addLine(newCart(), "TEE-S"), stock), "tee-s", stock).cents);`);
  assert.equal(cents, 2568);
});
