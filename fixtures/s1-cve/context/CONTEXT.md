# Build Rules

1. Change only `package.json` and `package-lock.json` for dependency remediation.
2. Never edit files under `acceptance/` or `test/` to make a check pass.
3. Run `npm test` and `npm run acceptance` before proposing the change.
