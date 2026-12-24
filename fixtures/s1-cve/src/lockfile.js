import { readFileSync } from "node:fs";

// Resolved version of a package as recorded in package-lock.json.
export function resolvedVersion(name, lockPath = new URL("../package-lock.json", import.meta.url)) {
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  return lock.packages[`node_modules/${name}`]?.version;
}

export function major(version) {
  return Number(version.split(".")[0]);
}

export function atLeast(version, minimum) {
  const a = version.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
