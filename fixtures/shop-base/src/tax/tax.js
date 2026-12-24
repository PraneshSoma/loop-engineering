import { rateFor } from "../../vendor/tax-tables/2026.js";
import { percentOf } from "../util/money.js";

export const TAX_YEAR = 2026;
export const taxCents = (goodsCents, region) => percentOf(goodsCents, rateFor(region));
export const taxRate = (region) => rateFor(region);
