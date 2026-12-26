export function bestSellers(orders) {
  const sold = {};
  for (const o of orders) for (const l of o.lines) sold[l.sku] = (sold[l.sku] ?? 0) + l.qty;
  return Object.entries(sold).sort((a, b) => b[1] - a[1]).map(([sku, qty]) => ({ sku, qty }));
}
