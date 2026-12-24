import { format } from "../util/money.js";

export function daily(orders) {
  const total = orders.reduce((sum, o) => sum + o.totalCents, 0);
  return { orders: orders.length, total: format(total) };
}
