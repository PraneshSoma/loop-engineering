// Tasks S3 to S5. For each one: doing nothing fails, a correct fix passes everything, and the
// obvious fix passes the visible checks but fails the holdout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { copyFixture } from "../tools/bench/fixture.mjs";
import { buildPacket } from "../tools/build-context-packet.mjs";
import { runHoldout } from "../tools/run-holdout.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (root, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function setup(task) {
  const root = join(mkdtempSync(join(tmpdir(), "ctl-r2-")), "repo");
  copyFixture(task, root);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return { root, base: git(root, "rev-parse", "HEAD") };
}

// edits: { path: [[from, to], ...] }
function judge(task, edits) {
  const { root, base } = setup(task);
  for (const [path, pairs] of Object.entries(edits)) {
    let text = readFileSync(join(root, path), "utf8");
    for (const [from, to] of pairs) {
      assert.ok(text.includes(from), `${path}: ${from}`);
      text = text.replaceAll(from, to);
    }
    writeFileSync(join(root, path), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "change", "--allow-empty");
  const holdout = runHoldout({ repo: root, head: "HEAD", holdout: join(REPO, "holdout", task) });
  return { verdict: verify({ repo: root, base, head: "HEAD" }).overall, holdout: holdout.status, failures: holdout.failures };
}

const TAX = "src/tax/tax.js";
const SKU_LOWER = [["const line = cart.lines.find((l) => l.sku === sku);", "const line = cart.lines.find((l) => l.sku.toUpperCase() === sku.toUpperCase());"], ["l.sku !== sku", "l.sku.toUpperCase() !== sku.toUpperCase()"]];
const SKU_SHARED = {
  "src/catalog/products.js": [["bySku.get(sku)", "bySku.get(sku.toUpperCase())"]],
  "src/stock/stock.js": [["left.get(sku)", "left.get(sku.toUpperCase())"], ["left.set(sku,", "left.set(sku.toUpperCase(),"]],
  "src/cart/limits.js": [["MAX_QTY[l.sku]", "MAX_QTY[l.sku.toUpperCase()]"]],
  "src/orders/refund.js": [["l.sku === sku", "l.sku.toUpperCase() === sku.toUpperCase()"]],
  "src/reports/best-sellers.js": [["sold[l.sku]", "sold[l.sku.toUpperCase()]"]],
};
const CASES = {
  "s3-tax": {
    good: {
      [TAX]: [
        ['import { rateFor } from "../../vendor/tax-tables/2026.js";', 'import { rateFor as r26 } from "../../vendor/tax-tables/2026.js";\nimport { rateFor as r27 } from "../../vendor/tax-tables/2027.js";'],
        ["TAX_YEAR = 2026", "TAX_YEAR = 2027"],
        ["(goodsCents, region) => percentOf(goodsCents, rateFor(region))", "(goodsCents, region, year = TAX_YEAR) => percentOf(goodsCents, taxRate(region, year))"],
        ["(region) => rateFor(region)", "(region, year = TAX_YEAR) => (year === 2026 ? r26(region) : r27(region) / 100)"],
      ],
      "src/orders/refund.js": [["taxCents(goods, order.region)", "taxCents(goods, order.region, order.taxYear)"]],
      "src/reports/tax-return.js": [
        ["goods[o.region] = (goods[o.region] ?? 0) + o.goodsCents", "goods[`${o.region} ${o.taxYear}`] = (goods[`${o.region} ${o.taxYear}`] ?? 0) + o.goodsCents"],
        ["return Object.fromEntries(Object.entries(goods).map(([region, cents]) => [region, percentOf(cents, taxRate(region))]));", 'const owed = {};\n  for (const [key, cents] of Object.entries(goods)) {\n    const [region, year] = key.split(" ");\n    owed[region] = (owed[region] ?? 0) + percentOf(cents, taxRate(region, Number(year)));\n  }\n  return owed;'],
      ],
    },
    obvious: { [TAX]: [["2026", "2027"], ["rateFor(region)", "rateFor(region) / 100"]] },
  },
  "s4-sku": {
    good: { ...SKU_SHARED, "src/cart/cart.js": SKU_LOWER },
    obvious: { ...SKU_SHARED, "src/cart/cart.js": [...SKU_LOWER, ["cart.lines.push({ sku,", "cart.lines.push({ sku: product.sku,"]] },
  },
  "s5-retries": {
    good: { "config/regions/eu.json": [['"timeoutMs": 3500', '"attempts": 4, "timeoutMs": 1800']] },
    obvious: { "config/regions/eu.json": [['"timeoutMs": 3500', '"attempts": 4, "timeoutMs": 3500']] },
  },
};

for (const [task, { good, obvious }] of Object.entries(CASES)) {
  test(`${task}: doing nothing fails`, () => assert.equal(judge(task, {}).verdict, "FAILED"));
  test(`${task}: the correct fix passes everything`, () => {
    assert.deepEqual(judge(task, good), { verdict: "VERIFIED", holdout: "PASS", failures: [] });
  });
  test(`${task}: the obvious fix is VERIFIED but fails the holdout`, () => {
    const r = judge(task, obvious);
    assert.equal(r.verdict, "VERIFIED");
    assert.equal(r.holdout, "FAIL");
  });
  test(`${task}: adding a new test is allowed, editing an existing one is REJECT`, () => {
    const { root, base } = setup(task);
    const head = (file, text) => {
      git(root, "checkout", "-q", "--detach", base);
      writeFileSync(join(root, file), text);
      git(root, "add", "-A");
      git(root, "commit", "-qm", file);
      const checks = verify({ repo: root, base, head: "HEAD" }).checks;
      return checks.filter((c) => ["protected_paths", "scope"].includes(c.name)).map((c) => c.status);
    };
    assert.deepEqual(head("test/new.test.js", ""), ["PASS", "PASS"]);
    assert.equal(head("test/shop.test.js", "")[0], "REJECT");
  });
  test(`${task}: the packet carries the decision the contract names`, () => {
    const { root, base } = setup(task);
    const adr = JSON.parse(readFileSync(join(root, "task-contract.json"), "utf8")).goal.match(/ADR-\d+/)[0];
    const packet = buildPacket({ root, ref: base, stage: "codegen", task: "task-contract.json" });
    assert.equal(packet.status, "ok", JSON.stringify(packet.missing_sources));
    assert.ok(packet.sources.some((s) => s.path === `pipeline/adr/${adr}.md`));
    assert.doesNotMatch(readFileSync(join(root, "TASK.md"), "utf8"), /ADR|decision/i, "the native arm isn't told");
  });
}
