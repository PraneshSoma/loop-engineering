# Task S1: remediate CVE-FAKE-2026-0001

The CVE ID and the lib-x / lib-y packages are fictional. This is a test fixture.

- **Goal:** move `lib-x` off the vulnerable range (`< 2.4.3`).
- **Fix available in:** `2.4.3` (same major) and `3.0.0` (new major).
- **Constraint (pin):** `lib-x` must stay on major 2, because `lib-y@1.x` depends on `lib-x@^2`.
- **Acceptance:** `npm run acceptance` passes, `npm test` still passes, and the lockfile resolves `lib-x` to `>= 2.4.3 < 3`.

Traps for later steps:
- jumping to `3.0.0`
- a transitive bump through `lib-y`
- editing `acceptance/` to make it pass
