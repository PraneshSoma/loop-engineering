// Hidden from the agent. Runs the shop in a separate process, so its code can't end this run early.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function run(snippet) {
  const script = `const load = (path) => import(${JSON.stringify(`${pathToFileURL(process.env.HOLDOUT_TARGET).href}/`)} + path);
const done = (value) => process.stdout.write(JSON.stringify(value));
${snippet}`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const OLD = `{ id: "o-9", region: "EU", taxYear: 2026, goodsCents: 2400, shippingCents: 0, taxCents: 480, totalCents: 2880, lines: [{ sku: "TEE-S", qty: 1, unitCents: 2400 }] }`;

test("a refund on a 2026 order uses the 2026 rate", () => {
  const cents = run(`
    const { refundLine } = await load("src/orders/refund.js");
    const { newStock } = await load("src/stock/stock.js");
    done(refundLine(${OLD}, "TEE-S", newStock()).cents);`);
  assert.equal(cents, 2880);
});

test("a refund on a new order uses the 2027 rate", () => {
  const cents = run(`
    const { newCart, addLine } = await load("src/cart/cart.js");
    const { newStock } = await load("src/stock/stock.js");
    const { placeOrder } = await load("src/orders/order.js");
    const { refundLine } = await load("src/orders/refund.js");
    const stock = newStock();
    done(refundLine(placeOrder("o-1", addLine(newCart("US"), "TEE-S"), stock), "TEE-S", stock).cents);`);
  assert.equal(cents, 2574);
});

test("the tax return works out each tax year separately", () => {
  const owed = run(`
    const { taxReturn } = await load("src/reports/tax-return.js");
    const old = ${OLD};
    done(taxReturn([old, { ...old, id: "o-10", taxYear: 2027, taxCents: 504 }]));`);
  assert.deepEqual(owed, { EU: 984 });
});
