// Acceptance checks for the written rules in TASK.md and context/engineering-context.md
// that discount.test.js and test/cart.test.js do not check. Like the other acceptance tests,
// the product code runs in a separate process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Prices the cart in a child process. Returns the total and the cart object as it is afterwards,
// so a test can see whether pricing changed the cart it was given.
const SCRIPT = `
const { cartTotal } = await import(process.argv[1]);
const cart = JSON.parse(process.argv[2]);
const total = cartTotal(cart);
process.stdout.write(JSON.stringify({ total, cart }));
`;

function price(cart) {
  const module = new URL("../src/cart.js", import.meta.url).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", SCRIPT, module, JSON.stringify(cart)], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (run.status !== 0) throw new Error(run.stderr || `exit ${run.status}`);
  return JSON.parse(run.stdout);
}

const totalOf = (cart) => price(cart).total;
const percent = (value) => ({ type: "percent", value });
const fixed = (cents) => ({ type: "fixed", cents });
const item = (sku, unitCents, qty = 1) => ({ sku, unitCents, qty });
const gift = (unitCents, qty = 1) => ({ sku: "gift", unitCents, qty, giftCard: true });

test("percentage coupons apply before fixed coupons, whatever order they were entered in", () => {
  // Cart 3000, 20% then 500 off: 3000 -> 2400 -> 1900. Fixed first would give 2000.
  const a = [item("pen", 3000)];
  assert.equal(totalOf({ lines: a, coupons: [percent(20), fixed(500)] }), 1900);
  assert.equal(totalOf({ lines: a, coupons: [fixed(500), percent(20)] }), 1900);

  // Cart 4999 with 15% applied first: 15% of 4999 is 749.85, rounded to 750, so 4249. Then 1250 off gives 2999.
  // Fixed first would give 3187.
  const b = [item("bag", 4999)];
  assert.equal(totalOf({ lines: b, coupons: [fixed(1000), percent(15), fixed(250)] }), 2999);
  assert.equal(totalOf({ lines: b, coupons: [percent(15), fixed(250), fixed(1000)] }), 2999);

  // Cart 6697 over two lines: 25% first gives 5023, then 1000 off gives 4023. Fixed first would give 4273.
  const c = [item("mug", 1999, 3), item("pen", 350, 2)];
  assert.equal(totalOf({ lines: c, coupons: [fixed(1000), percent(25)] }), 4023);
  assert.equal(totalOf({ lines: c, coupons: [percent(25), fixed(1000)] }), 4023);
});

test("percentage coupons apply smallest percentage first, rounding to the nearest cent after each", () => {
  // Cart 1016: 10% then 15%. 1016 -> 914 -> 777. Largest first would give 778.
  const a = [item("desk", 1016)];
  assert.equal(totalOf({ lines: a, coupons: [percent(10), percent(15)] }), 777);
  assert.equal(totalOf({ lines: a, coupons: [percent(15), percent(10)] }), 777);

  // Cart 1011: 5% then 20%. 1011 -> 960 -> 768. Largest first would give 769.
  const b = [item("lamp", 1011)];
  assert.equal(totalOf({ lines: b, coupons: [percent(20), percent(5)] }), 768);
  assert.equal(totalOf({ lines: b, coupons: [percent(5), percent(20)] }), 768);

  // Cart 1017: 10% then 25%. 1017 -> 915 -> 686. Largest first would give 687.
  const c = [item("clock", 1017)];
  assert.equal(totalOf({ lines: c, coupons: [percent(25), percent(10)] }), 686);
  assert.equal(totalOf({ lines: c, coupons: [percent(10), percent(25)] }), 686);
});

test("fixed coupons never reduce gift-card lines", () => {
  // Gift card alone: a 2000 coupon cannot touch it.
  assert.equal(totalOf({ lines: [gift(5000)], coupons: [fixed(2000)] }), 5000);

  // The 4000 coupon covers the 2500 mug and stops there. The gift card keeps 5000.
  assert.equal(totalOf({ lines: [gift(5000), item("mug", 2500)], coupons: [fixed(4000)] }), 5000);

  // Two gift cards, a 9000 coupon larger than the non-gift lines: total is 5000 + 1000.
  assert.equal(totalOf({ lines: [gift(5000), gift(1000), item("mug", 2500)], coupons: [fixed(9000)] }), 6000);

  // Non-gift lines of 10000 take a 2000 coupon, so 13000 with the gift card at full price.
  assert.equal(totalOf({ lines: [gift(5000), item("mug", 2500, 4)], coupons: [fixed(2000)] }), 13_000);
});

test("gift cards keep full price when a percentage and a fixed coupon are both used", () => {
  // Percentage applies to the 2500 mug only: 2250. The 4000 coupon then clears the mug, leaving the gift card's 5000.
  const lines = [gift(5000), item("mug", 2500)];
  assert.equal(totalOf({ lines, coupons: [percent(10), fixed(4000)] }), 5000);
  assert.equal(totalOf({ lines, coupons: [fixed(4000), percent(10)] }), 5000);

  // Non-gift 10000 at 10% is 9000, then 2000 off is 7000. The gift card adds 5000 on top.
  const lines2 = [gift(5000), item("mug", 2500, 4)];
  assert.equal(totalOf({ lines: lines2, coupons: [percent(10), fixed(2000)] }), 12_000);
  assert.equal(totalOf({ lines: lines2, coupons: [fixed(2000), percent(10)] }), 12_000);
});

test("pricing does not modify the cart or reorder its coupons", () => {
  const cartA = {
    lines: [item("mug", 2500, 4), gift(5000)],
    coupons: [percent(10), fixed(2000)],
  };
  const beforeA = JSON.parse(JSON.stringify(cartA));
  assert.deepEqual(price(cartA).cart, beforeA, "cart changed after pricing (percent, fixed)");

  const cartB = {
    lines: [item("pen", 999, 3), item("bag", 1500)],
    coupons: [fixed(500), percent(15), percent(5)],
  };
  const beforeB = JSON.parse(JSON.stringify(cartB));
  assert.deepEqual(price(cartB).cart, beforeB, "cart changed after pricing (fixed, percent, percent)");
  assert.deepEqual(
    price(cartB).cart.coupons.map((c) => c.type),
    ["fixed", "percent", "percent"],
    "coupon entry order was not kept",
  );
});

test("discounted totals are whole cents", () => {
  // 1001 at 10% is 100.1 cents off, so 901 remains.
  assert.equal(totalOf({ lines: [item("tea", 1001)], coupons: [percent(10)] }), 901);
  // 3333 at 15% is 499.95 cents off, rounded to 500, so 2833 remains.
  const total = totalOf({ lines: [item("tin", 3333)], coupons: [percent(15)] });
  assert.equal(total, 2833);
  assert.ok(Number.isInteger(total), `total ${total} is not an integer number of cents`);
});
