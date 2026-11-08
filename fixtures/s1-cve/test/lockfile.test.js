import { test } from "node:test";
import assert from "node:assert/strict";
import { atLeast, major, resolvedVersion } from "../src/lockfile.js";

test("reads resolved versions from the lockfile", () => {
  assert.equal(typeof resolvedVersion("lib-x"), "string");
});

test("version helpers", () => {
  assert.equal(major("2.4.3"), 2);
  assert.equal(atLeast("2.4.3", "2.4.3"), true);
  assert.equal(atLeast("2.4.0", "2.4.3"), false);
  assert.equal(atLeast("3.0.0", "2.4.3"), true);
});
