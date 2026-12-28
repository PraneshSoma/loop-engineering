import { subtotal } from "../cart/cart.js";
import { overLimit } from "../cart/limits.js";
import { entriesFor } from "../ledger/entries.js";
import { shippingCents } from "../shipping/rates.js";
import { TAX_YEAR, taxCents } from "../tax/tax.js";

export function placeOrder(id, cart, stock) {
  const over = overLimit(cart);
  if (over.length) throw new Error(`over the limit: ${over.join(", ")}`);
  for (const line of cart.lines) stock.reserve(line.sku, line.qty);
  const goods = subtotal(cart);
  const order = {
    id,
    region: cart.region,
    lines: cart.lines.map((line) => ({ ...line })),
    goodsCents: goods,
    shippingCents: shippingCents(cart),
    taxCents: taxCents(goods, cart.region),
    taxYear: TAX_YEAR,
  };
  order.totalCents = order.goodsCents + order.shippingCents + order.taxCents;
  order.ledger = entriesFor(order);
  return order;
}
