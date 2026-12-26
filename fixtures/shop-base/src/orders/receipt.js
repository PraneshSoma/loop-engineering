import { findProduct } from "../catalog/products.js";
import { format } from "../util/money.js";

export function receipt(order) {
  return [
    `Order ${order.id}`,
    ...order.lines.map((l) => `${l.qty} x ${findProduct(l.sku).name} ${format(l.unitCents * l.qty)}`),
    `Shipping ${format(order.shippingCents)}`,
    `Tax ${format(order.taxCents)}`,
    `Total ${format(order.totalCents)}`,
  ].join("\n");
}
