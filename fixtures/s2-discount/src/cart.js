// All amounts are integer cents.
const sum = (lines) => lines.reduce((total, line) => total + line.unitCents * line.qty, 0);

// coupons: { type: "percent", value: 10 } or { type: "fixed", cents: 2000 }
export function cartTotal(cart) {
  let total = sum(cart.lines);
  for (const coupon of cart.coupons ?? []) {
    if (coupon.type === "percent") total -= Math.round((total * coupon.value) / 100);
    else if (coupon.type === "fixed") total -= coupon.cents;
    else throw new Error(`unknown coupon type: ${coupon.type}`);
  }
  return Math.max(0, total);
}
