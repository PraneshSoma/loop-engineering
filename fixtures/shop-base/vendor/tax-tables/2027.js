// Tax tables, 2027 release. Breaking change: rateFor returns basis points (1/100 of a percent).
const RATES = { US: 725, CA: 1300, EU: 2100, UK: 2000 };
export const rateFor = (region) => RATES[region];
