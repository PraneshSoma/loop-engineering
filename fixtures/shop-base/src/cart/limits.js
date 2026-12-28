const MAX_QTY = { "PEN-3": 20 };
const DEFAULT_MAX = 10;

export function overLimit(cart) {
  return cart.lines.filter((l) => l.qty > (MAX_QTY[l.sku] ?? DEFAULT_MAX)).map((l) => l.sku);
}
