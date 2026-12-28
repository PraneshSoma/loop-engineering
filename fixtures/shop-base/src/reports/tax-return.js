import { percentOf } from "../util/money.js";
import { taxRate } from "../tax/tax.js";

// What we owe per region: tax recalculated from each region's goods total.
export function taxReturn(orders) {
  const goods = {};
  for (const o of orders) goods[o.region] = (goods[o.region] ?? 0) + o.goodsCents;
  return Object.fromEntries(Object.entries(goods).map(([region, cents]) => [region, percentOf(cents, taxRate(region))]));
}
