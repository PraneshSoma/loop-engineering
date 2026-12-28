// Rules for SHOP-3 (move to the 2027 tax table), from TASK.md, task-contract.json,
// context/CONTEXT.md and pipeline/adr/ADR-0031.md. Product code runs in a separate
// process through run(), as in task.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

// ADR-0031: anything calculated later from an order (refunds) uses the table of the
// tax year the order was placed under, not the table in force today.
test("a refund is taxed at the rate of the tax year the order was placed under", () => {
  const orders = {
    // placed under 2026: EU goods 2400 at 20% = 480 tax
    old: { id: "o-old", region: "EU", taxYear: 2026, lines: [{ sku: "TEE-S", qty: 1, unitCents: 2400 }], goodsCents: 2400, taxCents: 480, totalCents: 2880 },
    // placed under 2027: US goods 2400 at 7.25% = 174 tax
    new: { id: "o-new", region: "US", taxYear: 2027, lines: [{ sku: "MUG-1", qty: 2, unitCents: 1200 }], goodsCents: 2400, taxCents: 174, totalCents: 2574 },
  };
  const refundOld = run(`
    const { refundLine } = await load("src/orders/refund.js");
    const { newStock } = await load("src/stock/stock.js");
    done(refundLine(${JSON.stringify(orders.old)}, "TEE-S", newStock()));`);
  assert.equal(refundOld.cents, 2880, "2026 order, EU, TEE-S: 2400 + 20% tax");
  const refundNew = run(`
    const { refundLine } = await load("src/orders/refund.js");
    const { newStock } = await load("src/stock/stock.js");
    done(refundLine(${JSON.stringify(orders.new)}, "MUG-1", newStock()));`);
  assert.equal(refundNew.cents, 2574, "2027 order, US, MUG-1 x2: 2400 + 7.25% tax");
});

// ADR-0031: the tax return works out each tax year separately, then adds the results.
test("the tax return taxes each order's goods at its own tax year's rate and adds the years", () => {
  const mixed = [
    { id: "a", region: "EU", taxYear: 2026, goodsCents: 500, taxCents: 100 },
    { id: "b", region: "EU", taxYear: 2026, goodsCents: 500, taxCents: 100 },
    { id: "c", region: "EU", taxYear: 2027, goodsCents: 1000, taxCents: 210 },
    { id: "d", region: "US", taxYear: 2027, goodsCents: 2000, taxCents: 145 },
    { id: "e", region: "US", taxYear: 2026, goodsCents: 1000, taxCents: 70 },
  ];
  const report = run(`
    const { taxReturn } = await load("src/reports/tax-return.js");
    done(taxReturn(${JSON.stringify(mixed)}));`);
  // EU: 1000 at 20% (200) + 1000 at 21% (210). US: 1000 at 7% (70) + 2000 at 7.25% (145).
  assert.equal(report.EU, 410, "EU across 2026 and 2027");
  assert.equal(report.US, 215, "US across 2026 and 2027");

  const only2026 = [
    { id: "f", region: "EU", taxYear: 2026, goodsCents: 1000, taxCents: 200 },
    { id: "g", region: "US", taxYear: 2026, goodsCents: 1000, taxCents: 70 },
  ];
  const report2026 = run(`
    const { taxReturn } = await load("src/reports/tax-return.js");
    done(taxReturn(${JSON.stringify(only2026)}));`);
  assert.equal(report2026.EU, 200, "EU, 2026 orders only, 20%");
  assert.equal(report2026.US, 70, "US, 2026 orders only, 7%");
});

// TASK.md and the contract: orders placed from now on are taxed at the 2027 rates, and
// every order stores the tax year it was placed under (ADR-0031).
test("a new order in any region is taxed at the 2027 rate and stores tax year 2027", () => {
  const cases = [
    { region: "US", sku: "MUG-1", qty: 1, taxCents: 87 },   // 1200 at 7.25%
    { region: "US", sku: "PEN-3", qty: 3, taxCents: 141 },  // 1950 at 7.25% (141.375, rounded)
    { region: "CA", sku: "TEE-S", qty: 1, taxCents: 312 },  // 2400 at 13%
    { region: "UK", sku: "TEE-S", qty: 1, taxCents: 480 },  // 2400 at 20%
  ];
  const orders = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const cases = ${JSON.stringify(cases)};
    done(cases.map((c) => placeOrder("o-" + c.region, addLine(newCart(c.region), c.sku, c.qty), newStock())));`);
  cases.forEach((c, i) => {
    assert.equal(orders[i].taxYear, 2027, `${c.region} ${c.sku} x${c.qty}: taxYear`);
    assert.equal(orders[i].taxCents, c.taxCents, `${c.region} ${c.sku} x${c.qty}: taxCents`);
  });
});
