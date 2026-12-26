import { existsSync, readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(new URL(`../../config/${path}`, import.meta.url), "utf8"));

// Defaults, then the region's own file on top.
export function paymentSettings(region) {
  const file = `regions/${region.toLowerCase()}.json`;
  const own = existsSync(new URL(`../../config/${file}`, import.meta.url)) ? read(file).payments : {};
  return { ...read("defaults.json").payments, ...own };
}
