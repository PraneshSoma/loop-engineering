// Amounts are integer cents.
export const format = (cents) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
export const percentOf = (cents, percent) => Math.round((cents * percent) / 100);
