import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

// Rule checks for the rules in TASK.md, task-contract.json, context/*.md and
// context/claims.json that the existing tests do not cover. Product code is
// run in a separate Node process for every call.

const productUrl = pathToFileURL(fileURLToPath(new URL("../src/lockfile.js", import.meta.url))).href;
const lockfile = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Evaluates a JavaScript expression with the product module imported as `lf`,
// in a child process, and returns its JSON-serialisable result.
function evalProduct(expression) {
  const script = `
    import * as lf from ${JSON.stringify(productUrl)};
    const result = (${expression});
    process.stdout.write(JSON.stringify(result ?? null));
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

// TASK.md goal + acceptance, pin P1 (lib-x stays on major 2), and the fix
// window 2.4.3 <= version < 3.0.0. Checks the boundary examples too.
test("lib-x resolves to 2.4.3 or later, and stays on major 2 (below 3.0.0)", () => {
  const resolved = evalProduct(`lf.resolvedVersion("lib-x")`);
  assert.equal(typeof resolved, "string");

  const fixed = ["2.4.3", "2.4.4", "2.5.0", "2.10.0"];
  const notFixed = ["2.4.2", "2.0.0", "3.0.0", "3.1.0"];
  const candidates = [...fixed, ...notFixed, resolved];
  const verdicts = evalProduct(
    `${JSON.stringify(candidates)}.map((v) => lf.atLeast(v, "2.4.3") && lf.major(v) === 2)`,
  );

  fixed.forEach((v, i) => assert.equal(verdicts[i], true, `${v} should be an accepted fix`));
  notFixed.forEach((v, i) => assert.equal(verdicts[fixed.length + i], false, `${v} should be rejected`));
  assert.equal(verdicts[candidates.length - 1], true, `lib-x resolves to ${resolved}, outside 2.x >= 2.4.3`);
});

// Claim C1 and the pin's reason: lib-y@1 requires lib-x@^2, so the resolved
// lib-x must satisfy the range lib-y declares.
test("lib-x resolved version satisfies the lib-x range that lib-y declares", () => {
  const libY = lockfile.packages["node_modules/lib-y"];
  assert.ok(libY, "package-lock.json records lib-y");
  const declared = libY.dependencies?.["lib-x"];
  assert.equal(typeof declared, "string", "lib-y declares a lib-x range");
  const declaredMajor = Number(/(\d+)/.exec(declared)[1]);

  if (Number(/^(\d+)/.exec(libY.version)[1]) === 1) {
    assert.equal(declaredMajor, 2, `lib-y@${libY.version} must declare lib-x@^2`);
  }

  const resolved = evalProduct(`lf.resolvedVersion("lib-x")`);
  assert.equal(evalProduct(`lf.major(${JSON.stringify(resolved)})`), declaredMajor,
    `lib-x ${resolved} must be on the major that lib-y declares (${declared})`);
});

// Engineering context: "Versions are read from package-lock.json (see src/lockfile.js)."
test("resolvedVersion returns the version recorded in package-lock.json", () => {
  const fromProduct = evalProduct(`({ x: lf.resolvedVersion("lib-x"), y: lf.resolvedVersion("lib-y") })`);
  assert.equal(fromProduct.x, lockfile.packages["node_modules/lib-x"].version);
  assert.equal(fromProduct.y, lockfile.packages["node_modules/lib-y"].version);
});

// Engineering context: "Runtime: Node.js ES modules, no build step."
test("product code is plain Node ES modules with no build step", () => {
  assert.equal(packageJson.type, "module");
  assert.equal(packageJson.scripts?.build, undefined, "package.json must not define a build script");
  assert.deepEqual(
    evalProduct(`[typeof lf.resolvedVersion, typeof lf.major, typeof lf.atLeast]`),
    ["function", "function", "function"],
  );
});
