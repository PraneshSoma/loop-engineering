// Tax tables, 2026 release. rateFor returns a percentage.
const RATES = { US: 7, CA: 13, EU: 20, UK: 20 };
export const rateFor = (region) => RATES[region];
