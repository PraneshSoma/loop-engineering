const PRODUCTS = [
  { sku: "MUG-1", name: "Mug", cents: 1200, grams: 350 },
  { sku: "TEE-S", name: "T-shirt, small", cents: 2400, grams: 180 },
  { sku: "TEE-L", name: "T-shirt, large", cents: 2400, grams: 210 },
  { sku: "PEN-3", name: "Pens, pack of 3", cents: 650, grams: 40 },
];
const bySku = new Map(PRODUCTS.map((product) => [product.sku, product]));

export function findProduct(sku) {
  const product = bySku.get(sku);
  if (!product) throw new Error(`unknown sku: ${sku}`);
  return product;
}
export const allProducts = () => [...PRODUCTS];
