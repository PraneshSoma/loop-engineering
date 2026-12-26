import { findProduct } from "../catalog/products.js";
import { zoneFor } from "./zones.js";

const BASE = { home: 500, near: 900, far: 1600 };

export function shippingCents(cart) {
  if (!cart.lines.length) return 0;
  const grams = cart.lines.reduce((sum, l) => sum + findProduct(l.sku).grams * l.qty, 0);
  return BASE[zoneFor(cart.region)] + Math.ceil(grams / 1000) * 100;
}
