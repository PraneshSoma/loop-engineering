import { findProduct } from "../catalog/products.js";

export const newCart = (region = "US") => ({ region, lines: [] });

export function addLine(cart, sku, qty = 1) {
  const product = findProduct(sku);
  const line = cart.lines.find((l) => l.sku === sku);
  if (line) line.qty += qty;
  else cart.lines.push({ sku, qty, unitCents: product.cents });
  return cart;
}

export function removeLine(cart, sku) {
  cart.lines = cart.lines.filter((l) => l.sku !== sku);
  return cart;
}

export const subtotal = (cart) => cart.lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
