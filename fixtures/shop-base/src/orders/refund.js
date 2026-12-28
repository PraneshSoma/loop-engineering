import { entryRef } from "../ledger/entries.js";
import { taxCents } from "../tax/tax.js";

// Refunds one line of a stored order, tax included.
export function refundLine(order, sku, stock) {
  const line = order.lines.find((l) => l.sku === sku);
  if (!line) throw new Error(`not on this order: ${sku}`);
  const goods = line.unitCents * line.qty;
  stock.release(line.sku, line.qty);
  return { ref: entryRef(order, line), cents: goods + taxCents(goods, order.region) };
}
