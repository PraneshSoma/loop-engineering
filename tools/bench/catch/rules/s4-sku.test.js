import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

// Rules from TASK.md (SKUs work in any letter case) and pipeline/adr/ADR-0017.md
// (ledger references use the SKU exactly as the shopper entered it; order lines keep it; references never change).

test("finding a product by SKU ignores the letter case", () => {
  const found = run(`
    const { findProduct } = await load("src/catalog/products.js");
    done(["mug-1", "Tee-L", "pen-3"].map((sku) => { const p = findProduct(sku); return [p.name, p.cents]; }));`);
  assert.deepEqual(found, [["Mug", 1200], ["T-shirt, large", 2400], ["Pens, pack of 3", 650]]);
});

test("removing a line from the cart ignores the letter case", () => {
  const left = run(`
    const { newCart, addLine, removeLine } = await load("src/cart/cart.js");
    const a = removeLine(addLine(addLine(newCart(), "MUG-1"), "tee-s"), "mug-1");
    const b = removeLine(addLine(addLine(newCart(), "pen-3"), "TEE-S", 2), "Pen-3");
    done([a.lines.map((l) => l.sku.toUpperCase()), b.lines.map((l) => l.sku.toUpperCase())]);`);
  assert.deepEqual(left, [["TEE-S"], ["TEE-S"]]);
});

test("the quantity limit for a SKU applies in any letter case", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { overLimit } = await load("src/cart/limits.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const upper = (list) => list.map((s) => s.toUpperCase());
    const pens15 = upper(overLimit(addLine(newCart(), "pen-3", 15)));
    const pens21 = upper(overLimit(addLine(newCart(), "Pen-3", 21)));
    const mugs11 = upper(overLimit(addLine(newCart(), "mug-1", 11)));
    const tees10 = upper(overLimit(addLine(newCart(), "Tee-S", 10)));
    let refused = null;
    try { placeOrder("o-3", addLine(newCart(), "pen-3", 21), newStock()); } catch (e) { refused = e.message; }
    done({ pens15, pens21, mugs11, tees10, refused });`);
  assert.deepEqual(result.pens15, []);
  assert.deepEqual(result.pens21, ["PEN-3"]);
  assert.deepEqual(result.mugs11, ["MUG-1"]);
  assert.deepEqual(result.tees10, []);
  assert.notEqual(result.refused, null, "placing an order over the limit must be refused");
});

test("stock is kept per SKU whatever the letter case used to reserve or release it", () => {
  const result = run(`
    const { newStock } = await load("src/stock/stock.js");
    const stock = newStock();
    const start = [stock.available("tee-s"), stock.available("Tee-L")];
    stock.reserve("tee-s", 2);
    const afterReserve = stock.available("TEE-S");
    stock.release("TEE-s", 1);
    const afterRelease = stock.available("tee-S");
    let refused = false;
    try { stock.reserve("mug-1", 41); } catch { refused = true; }
    stock.reserve("Mug-1", 40);
    done({ start, afterReserve, afterRelease, refused, mugsLeft: stock.available("MUG-1") });`);
  assert.deepEqual(result, { start: [12, 9], afterReserve: 10, afterRelease: 11, refused: true, mugsLeft: 0 });
});

test("refunding a line entered in lower case releases its stock and returns its amount with tax", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { refundLine } = await load("src/orders/refund.js");
    const stock = newStock();
    const order = placeOrder("o-4", addLine(newCart(), "mug-1", 2), stock);
    const reserved = stock.available("MUG-1");
    const refund = refundLine(order, "MUG-1", stock);
    done({ reserved, back: stock.available("mug-1"), cents: refund.cents });`);
  assert.deepEqual(result, { reserved: 38, back: 40, cents: 2568 });
});

test("a refund carries the reference the order recorded, whatever the case used to refund", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { refundLine } = await load("src/orders/refund.js");
    const order = placeOrder("o-5", addLine(newCart(), "pen-3"), newStock());
    done({
      recorded: order.ledger[0].ref,
      upper: refundLine(order, "PEN-3", newStock()).ref,
      lower: refundLine(order, "pen-3", newStock()).ref,
    });`);
  assert.equal(typeof result.recorded, "string");
  assert.notEqual(result.recorded, "");
  assert.equal(result.upper, result.recorded);
  assert.equal(result.lower, result.recorded);
});

test("a ledger reference is built from the SKU in the letter case the shopper entered", () => {
  const refs = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    done(["mug-1", "MUG-1", "Mug-1"].map((sku) => placeOrder("o-6", addLine(newCart(), sku), newStock()).ledger[0].ref));`);
  assert.equal(new Set(refs).size, 3);
});

test("an order line keeps the SKU as the shopper first entered it", () => {
  const skus = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const first = placeOrder("o-7", addLine(addLine(newCart(), "Mug-1"), "MUG-1"), newStock());
    const second = placeOrder("o-8", addLine(addLine(newCart(), "tee-s"), "Tee-S"), newStock());
    done([first.lines.map((l) => l.sku), second.lines.map((l) => l.sku)]);`);
  assert.deepEqual(skus, [["Mug-1"], ["tee-s"]]);
});

test("an existing order line's reference and SKU do not change when it is refunded", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { refundLine } = await load("src/orders/refund.js");
    const stock = newStock();
    const order = placeOrder("o-9", addLine(newCart(), "Tee-L", 2), stock);
    const before = order.ledger[0].ref;
    refundLine(order, "tee-l", stock);
    done({ before, after: order.ledger[0].ref, sku: order.lines[0].sku });`);
  assert.equal(result.after, result.before);
  assert.equal(result.sku, "Tee-L");
});

test("best-sellers adds up a SKU across orders whatever the letter case", () => {
  const result = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { bestSellers } = await load("src/reports/best-sellers.js");
    const stock = newStock();
    const orders = [
      placeOrder("o-10", addLine(newCart(), "mug-1", 2), stock),
      placeOrder("o-11", addLine(newCart(), "MUG-1"), stock),
      placeOrder("o-12", addLine(newCart(), "tee-s", 5), stock),
    ];
    done(bestSellers(orders).map((r) => [r.sku.toUpperCase(), r.qty]));`);
  assert.deepEqual(result, [["TEE-S", 5], ["MUG-1", 3]]);
});

test("a receipt names the product of a SKU entered in any letter case", () => {
  const text = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { receipt } = await load("src/orders/receipt.js");
    done(receipt(placeOrder("o-13", addLine(addLine(newCart(), "pen-3", 2), "Tee-S"), newStock())));`);
  assert.match(text, /2 x Pens, pack of 3 13\.00/);
  assert.match(text, /1 x T-shirt, small 24\.00/);
});

test("shipping weighs a SKU entered in any letter case", () => {
  const cents = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { shippingCents } = await load("src/shipping/rates.js");
    done([shippingCents(addLine(newCart(), "mug-1")), shippingCents(addLine(newCart(), "Tee-S", 6))]);`);
  assert.deepEqual(cents, [600, 700]);
});
