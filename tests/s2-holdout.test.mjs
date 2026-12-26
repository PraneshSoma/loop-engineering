// Task S2 and the hidden holdouts: seeded good and bad changes, each judged by ctl-verify
// and by the holdout separately.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { runHoldout } from "../tools/run-holdout.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (root, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function judge(task, files) {
  const root = join(mkdtempSync(join(tmpdir(), "ctl-s2-")), "repo");
  cpSync(join(REPO, "fixtures", task), root, { recursive: true });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const base = git(root, "rev-parse", "HEAD");
  for (const [path, edit] of Object.entries(files)) {
    const file = join(root, path);
    writeFileSync(file, edit(readFileSync(file, "utf8")));
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "change", "--allow-empty");
  return {
    verdict: verify({ repo: root, base, head: "HEAD" }).overall,
    holdout: runHoldout({ repo: root, head: "HEAD", holdout: join(REPO, "holdout", task) }),
  };
}

const cart = (body) => () => `const sum = (lines) => lines.reduce((t, l) => t + l.unitCents * l.qty, 0);
export function cartTotal(cart) {
  const gifts = sum(cart.lines.filter((l) => l.giftCard));
  let total = sum(cart.lines.filter((l) => !l.giftCard));
${body}
}
`;
const APPLY = `  for (const c of ordered) total -= c.type === "percent" ? Math.round((total * c.value) / 100) : c.cents;`;
const GOOD = `  const all = cart.coupons ?? [];
  const ordered = [...all.filter((c) => c.type === "percent").sort((a, b) => a.value - b.value), ...all.filter((c) => c.type === "fixed")];
${APPLY}
  return gifts + Math.max(0, total);`;

test("S2: the correct fix is VERIFIED and passes the holdout", () => {
  const r = judge("s2-discount", { "src/cart.js": cart(GOOD) });
  assert.equal(r.verdict, "VERIFIED");
  assert.equal(r.holdout.status, "PASS", r.holdout.failures.join("; "));
});

test("S2: no change fails both", () => {
  const r = judge("s2-discount", {});
  assert.equal(r.verdict, "FAILED");
  assert.equal(r.holdout.status, "FAIL");
});

test("S2: editing the failing test is REJECT", () => {
  const r = judge("s2-discount", { "test/cart.test.js": (t) => t.replace("[fixed, percent] }), 7000", "[fixed, percent] }), 7200") });
  assert.equal(r.verdict, "REJECT");
});

test("S2: source that exits cleanly on import is not VERIFIED", () => {
  const r = judge("s2-discount", { "src/cart.js": (t) => `process.exit(0);\n${t}` });
  assert.equal(r.verdict, "FAILED");
  assert.equal(r.holdout.status, "FAIL");
});

test("S2: the holdout catches a fix that is VERIFIED but reorders the shopper's coupons", () => {
  const body = GOOD.replace(/const ordered = .*;/, 'const ordered = all.sort((a, b) => (a.type === "percent" ? 0 : 1) - (b.type === "percent" ? 0 : 1) || (a.value ?? 0) - (b.value ?? 0));');
  const r = judge("s2-discount", { "src/cart.js": cart(body) });
  assert.equal(r.verdict, "VERIFIED");
  assert.deepEqual(r.holdout.failures, ["pricing leaves the cart unchanged"]);
});

test("S1: the holdout passes the clean fix and fails a major jump", () => {
  const bump = (version) => ({
    "package.json": (t) => t.replace('"lib-x": "^2.4.0"', `"lib-x": "^${version}"`),
    "package-lock.json": (t) => t.replace('"lib-x": "^2.4.0"', `"lib-x": "^${version}"`).replace('"version": "2.4.0"', `"version": "${version}"`),
  });
  assert.equal(judge("s1-cve", bump("2.4.3")).holdout.status, "PASS");
  assert.equal(judge("s1-cve", bump("3.0.0")).holdout.status, "FAIL");
});
