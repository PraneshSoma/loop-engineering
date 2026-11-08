import { test } from "node:test";
import assert from "node:assert/strict";
import { atLeast, resolvedVersion } from "../src/lockfile.js";

// Acceptance test for TASK.md. Fails on the vulnerable baseline, passes once fixed.
test("lib-x is no longer vulnerable to CVE-FAKE-2026-0001", () => {
  assert.ok(atLeast(resolvedVersion("lib-x"), "2.4.3"));
});
