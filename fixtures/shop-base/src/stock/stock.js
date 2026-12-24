const START = { "MUG-1": 40, "TEE-S": 12, "TEE-L": 9, "PEN-3": 100 };

export function newStock(levels = START) {
  const left = new Map(Object.entries(levels));
  return {
    available: (sku) => left.get(sku) ?? 0,
    reserve(sku, qty) {
      if ((left.get(sku) ?? 0) < qty) throw new Error(`not enough stock: ${sku}`);
      left.set(sku, left.get(sku) - qty);
    },
    release(sku, qty) {
      left.set(sku, (left.get(sku) ?? 0) + qty);
    },
  };
}
