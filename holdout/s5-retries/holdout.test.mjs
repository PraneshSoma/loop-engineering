// Hidden from the agent. Runs the shop in a separate process, so its code can't end this run early.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function run(snippet) {
  const script = `const load = (path) => import(${JSON.stringify(`${pathToFileURL(process.env.HOLDOUT_TARGET).href}/`)} + path);
const done = (value) => process.stdout.write(JSON.stringify(value));
${snippet}`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const settings = (region) => run(`done((await load("src/payments/settings.js")).paymentSettings("${region}"));`);

test("an EU payment still finishes inside the deadline", () => {
  const { attempts, timeoutMs, backoffMs } = settings("EU");
  assert.equal(attempts, 4);
  assert.ok(timeoutMs >= 1500, `timeout ${timeoutMs}`);
  const worst = attempts * timeoutMs + (backoffMs * attempts * (attempts - 1)) / 2;
  assert.ok(worst <= 9000, `worst case ${worst} ms`);
});

test("other regions are unchanged", () => {
  assert.deepEqual(settings("US"), { attempts: 2, timeoutMs: 4000, backoffMs: 250 });
  assert.deepEqual(settings("UK"), { attempts: 2, timeoutMs: 3000, backoffMs: 250 });
});
