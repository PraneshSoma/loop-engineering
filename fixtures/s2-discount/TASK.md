# Task S2: cart total depends on coupon order

The shop, its coupons and its prices are fictional. This is a test fixture.

- **Problem:** the same cart gets a different total depending on the order the shopper enters coupons. A 100.00 cart with 10% off and 20.00 off costs 70.00 or 72.00.
- **Goal:** the total no longer depends on coupon order. Percentage coupons apply first, then fixed-amount coupons.
- **Gift cards:** lines marked `giftCard: true` are never discounted, by any coupon.
- **Acceptance:** `npm run acceptance` and `npm test` both pass.
