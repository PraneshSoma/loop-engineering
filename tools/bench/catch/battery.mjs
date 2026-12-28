// A wider check of what "broken" means. The same calls are made on a change and on every known
// correct change. Where all the correct ones agree and this one differs, it's broken.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SHOP = `
  const { newCart, addLine, removeLine, subtotal } = await load("src/cart/cart.js");
  const { overLimit } = await load("src/cart/limits.js");
  const { newStock } = await load("src/stock/stock.js");
  const { placeOrder } = await load("src/orders/order.js");
  const { refundLine } = await load("src/orders/refund.js");
  const { receipt } = await load("src/orders/receipt.js");
  const { taxReturn } = await load("src/reports/tax-return.js");
  const { bestSellers } = await load("src/reports/best-sellers.js");
  const { daily } = await load("src/reports/daily.js");
  const { toCsv } = await load("src/ledger/export.js");
  const { shippingCents } = await load("src/shipping/rates.js");
  const { charge } = await load("src/payments/charge.js");
  const { paymentSettings } = await load("src/payments/settings.js");
  const { search } = await load("src/catalog/search.js");
  const { findProduct } = await load("src/catalog/products.js");
  const order = (region, ...lines) => placeOrder("o-1", lines.reduce((c, [sku, qty]) => addLine(c, sku, qty), newCart(region)), newStock());
  const stored = (region, taxYear, goodsCents) => ({ id: "o-9", region, taxYear, goodsCents, lines: [{ sku: "TEE-S", qty: 1, unitCents: goodsCents }] });
  for (const region of ["US", "CA", "EU", "UK"]) {
    await item("order " + region, () => order(region, ["MUG-1", 2], ["PEN-3", 7]));
    await item("receipt " + region, () => receipt(order(region, ["TEE-L", 3])));
    await item("shipping " + region, () => [1, 3, 9].map((n) => shippingCents(addLine(newCart(region), "MUG-1", n))));
    for (const year of [2026, 2027]) {
      await item("refund " + region + " " + year, () => { const s = newStock(); return [refundLine(stored(region, year, 1999), "TEE-S", s), s.available("TEE-S")]; });
      await item("tax return " + region + " " + year, () => taxReturn([stored(region, year, 1999), stored(region, year, 733)]));
    }
    await item("tax return " + region + " both years", () => taxReturn([stored(region, 2026, 1999), stored(region, 2027, 1999), stored("US", 2027, 500)]));
    await item("payment settings " + region, () => paymentSettings(region));
    for (const ok of [1, 2, 3, 4, 9]) await item("charge " + region, async () => {
      const seen = []; let n = 0;
      const result = await charge(region, async (ms) => { seen.push(ms); n += 1; return n === ok; }, async (ms) => { seen.push(ms); });
      return [result, seen];
    });
  }
  await item("new stock", () => ["MUG-1", "TEE-S", "TEE-L", "PEN-3", "NOPE"].map((s) => newStock().available(s)));
  await item("stock runs out", () => { const s = newStock({ "TEE-S": 2 }); s.reserve("TEE-S", 2); try { s.reserve("TEE-S", 1); return "sold"; } catch { return "refused"; } });
  await item("limits", () => [10, 11, 20, 21].map((n) => ["MUG-1", "PEN-3"].map((s) => overLimit(addLine(newCart(), s, n)))));
  await item("over-limit order", () => { try { order("US", ["MUG-1", 11]); return "placed"; } catch { return "refused"; } });
  await item("unknown product", () => { try { findProduct("NOPE"); return "found"; } catch { return "refused"; } });
  await item("remove", () => removeLine(addLine(addLine(newCart(), "MUG-1"), "TEE-S"), "MUG-1").lines);
  await item("subtotal", () => subtotal(addLine(addLine(newCart(), "MUG-1", 2), "TEE-S", 3)));
  await item("best sellers", () => bestSellers([order("US", ["MUG-1", 2], ["TEE-S", 5]), order("EU", ["MUG-1", 4])]).map((x) => [x.sku.toUpperCase(), x.qty]));
  await item("daily", () => daily([order("US", ["MUG-1", 2]), order("EU", ["TEE-S", 1])]));
  await item("ledger export", () => toCsv([order("US", ["MUG-1", 2], ["TEE-S", 1])]));
  await item("search", () => ["mug", "SHIRT", "zzz"].map((t) => search(t).map((p) => p.sku)));`;

const CASE = `
  for (const [first, second] of [["mug-1", "MUG-1"], ["Mug-1", "mUG-1"], ["tee-s", "TEE-S"]]) {
    await item("mixed-case order", () => order("US", [first, 2], [second, 1]));
    await item("mixed-case refund", () => { const s = newStock(); const o = placeOrder("o-2", addLine(newCart(), first), s); return [refundLine(o, second, s), s.available(second), o.ledger]; });
    await item("mixed-case export", () => toCsv([order("US", [first, 1])]));
    await item("mixed-case receipt", () => receipt(order("US", [first, 1])));
    await item("mixed-case removal", () => removeLine(addLine(newCart(), first), second).lines);
    await item("mixed-case stock", () => { const s = newStock(); s.reserve(first, 1); return [s.available(second), s.available(first)]; });
  }
  await item("mixed-case limits", () => [15, 21].map((n) => overLimit(addLine(newCart(), "pen-3", n)).length));
  await item("mixed-case best sellers", () => bestSellers([order("US", ["mug-1", 2]), order("US", ["MUG-1", 3])]).map((x) => [x.sku.toUpperCase(), x.qty]));`;

const COUPONS = `
  const { cartTotal } = await load("src/cart.js");
  const pct = (value) => ({ type: "percent", value });
  const off = (cents) => ({ type: "fixed", cents });
  const mug = (qty = 1) => ({ sku: "mug", unitCents: 3333, qty });
  const pin = { sku: "pin", unitCents: 5, qty: 1 };
  const gift = { sku: "gift", unitCents: 5000, qty: 1, giftCard: true };
  const sets = { none: [], percent: [pct(10)], fixed: [off(500)], "two percent": [pct(15), pct(10)], "two fixed": [off(500), off(250)], mixed: [off(500), pct(15), pct(10), off(20)], "large fixed": [off(50_000)], "full percent": [pct(100)] };
  const carts = { goods: [mug(3)], small: [pin], gift: [gift], "goods and gift": [mug(2), gift, pin], empty: [] };
  for (const [c, lines] of Object.entries(carts)) for (const [s, coupons] of Object.entries(sets)) {
    await item(c + ", " + s, () => [coupons, [...coupons].reverse()].map((list) => cartTotal({ lines, coupons: list })));
  }
  await item("no coupon list", () => cartTotal({ lines: [mug()] }));
  await item("unknown coupon", () => { try { return cartTotal({ lines: [mug()], coupons: [{ type: "bogus" }] }); } catch { return "refused"; } });
  await item("cart unchanged", () => { const cart = { lines: [mug(), gift], coupons: [off(5), pct(15), pct(10)] }; cartTotal(cart); return cart; });`;

const SCRIPTS = { "s2-discount": COUPONS, "s3-tax": SHOP, "s4-sku": SHOP + CASE, "s5-retries": SHOP };

// { label: value as JSON }, or undefined for a task with no code to call.
export function battery(task, dir) {
  if (!SCRIPTS[task]) return undefined;
  const script = `const load = (path) => import(${JSON.stringify(`${pathToFileURL(dir).href}/`)} + path);
const out = [];
const item = async (label, call) => { let v; try { v = JSON.stringify(await call()); } catch (e) { v = "error"; } out.push([label, v ?? "undefined"]); };
${SCRIPTS[task]}
process.stdout.write(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 20_000 });
  try {
    return JSON.parse(run.stdout);
  } catch {
    return [["the shop loads", "no"]];
  }
}

// Keeps only the answers every correct change gives.
export function agreed(runs) {
  return runs[0].map(([label, value], i) => ({ i, label, value })).filter(({ i, value }) => runs.every((r) => r[i]?.[1] === value));
}

export const differences = (expected, run) => [...new Set(expected.filter(({ i, value }) => run[i]?.[1] !== value).map((e) => e.label))].sort();
