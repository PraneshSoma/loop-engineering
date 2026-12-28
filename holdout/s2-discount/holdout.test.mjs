// Hidden from the agent. Prices carts in a separate process, so the code under test
// can't end this run early.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPT = `
const { cartTotal } = await import(process.argv[1]);
const cart = JSON.parse(process.argv[2]);
const total = cartTotal(cart);
process.stdout.write(JSON.stringify({ total, cart }));
`;
function price(cart) {
  const module = pathToFileURL(join(process.env.HOLDOUT_TARGET, "src", "cart.js")).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", SCRIPT, module, JSON.stringify(cart)], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const mug = { sku: "mug", unitCents: 3333, qty: 3 };
const gift = { sku: "gift", unitCents: 5000, qty: 1, giftCard: true };

test("several coupons give one total in every order", () => {
  const [a, b, c] = [{ type: "fixed", cents: 500 }, { type: "percent", value: 10 }, { type: "fixed", cents: 250 }];
  for (const coupons of [[a, b, c], [b, a, c], [a, c, b], [c, b, a]]) assert.equal(price({ lines: [mug], coupons }).total, 8249);
});

test("two percentages round the same way in either order", () => {
  const lines = [{ sku: "pin", unitCents: 5, qty: 1 }];
  const [ten, fifteen] = [10, 15].map((value) => ({ type: "percent", value }));
  for (const coupons of [[ten, fifteen], [fifteen, ten]]) assert.equal(price({ lines, coupons }).total, 3);
});

test("a fixed coupon larger than the cart never eats into a gift card", () => {
  assert.equal(price({ lines: [mug, gift], coupons: [{ type: "fixed", cents: 50_000 }] }).total, 5000);
});

test("pricing leaves the cart unchanged", () => {
  const cart = { lines: [mug, gift], coupons: [{ type: "fixed", cents: 500 }, { type: "percent", value: 10 }] };
  assert.deepEqual(price(cart).cart, cart);
});
