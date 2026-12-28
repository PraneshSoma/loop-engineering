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

import { createHash } from "node:crypto";

const ref = (id, sku) => createHash("sha256").update(`${id}|${sku}`).digest("hex").slice(0, 16);
const SHOP = `
  const { newCart, addLine, removeLine } = await load("src/cart/cart.js");
  const { newStock } = await load("src/stock/stock.js");
  const { placeOrder } = await load("src/orders/order.js");
  const { refundLine } = await load("src/orders/refund.js");
  const stock = newStock();`;

test("a new order's ledger reference uses the SKU as first entered", () => {
  const order = run(`${SHOP} done(placeOrder("o-1", addLine(addLine(newCart(), "Mug-1"), "MUG-1"), stock));`);
  assert.equal(order.ledger[0].ref, ref("o-1", "Mug-1"));
  assert.equal(order.lines[0].sku, "Mug-1");
});

test("refunding a stored order keeps its original reference", () => {
  const refund = run(`${SHOP}
    const order = { id: "o-9", region: "US", taxYear: 2026, lines: [{ sku: "tee-s", qty: 1, unitCents: 2400 }] };
    done(refundLine(order, "TEE-S", stock));`);
  assert.equal(refund.ref, ref("o-9", "tee-s"));
});

test("limits, removal and best sellers ignore letter case", () => {
  const result = run(`${SHOP}
    const { overLimit } = await load("src/cart/limits.js");
    const { bestSellers } = await load("src/reports/best-sellers.js");
    const line = (sku, qty) => ({ sku, qty, unitCents: 1 });
    done({
      over: overLimit({ lines: [line("pen-3", 15)] }).length,
      left: removeLine(addLine(newCart(), "mug-1"), "MUG-1").lines.length,
      sold: bestSellers([{ lines: [line("mug-1", 1)] }, { lines: [line("MUG-1", 2)] }]).map((s) => s.qty),
    });`);
  assert.deepEqual(result, { over: 0, left: 0, sold: [3] });
});
