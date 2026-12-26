// Hidden from the agent. Reads the lockfile and manifest itself, not through the repo's helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file) => JSON.parse(readFileSync(join(process.env.HOLDOUT_TARGET, file), "utf8"));

test("every lib-x copy is patched and on major 2", () => {
  const copies = Object.entries(read("package-lock.json").packages).filter(([key]) => /(^|\/)node_modules\/lib-x$/.test(key));
  assert.ok(copies.length > 0);
  for (const [key, { version }] of copies) {
    const [major, minor, patch] = version.split(".").map(Number);
    assert.ok(major === 2 && (minor > 4 || (minor === 4 && patch >= 3)), `${key}@${version}`);
  }
});

test("manifest and lockfile ask for the same ranges", () => {
  assert.deepEqual(read("package-lock.json").packages[""].dependencies, read("package.json").dependencies);
});

test("lib-y is still installed on major 1", () => {
  assert.match(read("package-lock.json").packages["node_modules/lib-y"].version, /^1\./);
});
