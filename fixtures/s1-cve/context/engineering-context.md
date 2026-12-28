# Engineering Context

- Runtime: Node.js ES modules, no build step.
- `lib-y@1.x` declares a dependency on `lib-x@^2`, so `lib-x` must stay on major 2 until `lib-y` moves.
- Versions are read from `package-lock.json` (see `src/lockfile.js`).
