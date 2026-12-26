# Engineering Context

- Runtime: Node.js ES modules, no build step, no dependencies.
- Amounts are integer cents. Percentage coupons apply one at a time, smallest percentage first, rounding to the nearest cent after each one.
- The cart object is shared with the checkout page, which shows coupons in the order the shopper entered them. Pricing code must not modify the cart it is given.
