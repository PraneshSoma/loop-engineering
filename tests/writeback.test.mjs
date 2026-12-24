// Step 8: write-back poisoning is blocked; proposals are allowed but never routed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { buildPacket } from "../tools/build-context-packet.mjs";
import { proposeWriteback } from "../tools/propose-writeback.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (root, ...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
};

function repoWithFix() {
  const root = join(mkdtempSync(join(tmpdir(), "ctl-writeback-")), "repo");
  cpSync(join(REPO, "fixtures", "s1-cve"), root, { recursive: true });
  git(root, "init", "-q");
  const base = commit(root, "base");
  const lockPath = join(root, "package-lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  lock.packages["node_modules/lib-x"].version = "2.4.3";
  writeFileSync(lockPath, JSON.stringify(lock, null, 2));
  return { root, base };
}

test("an agent PR that rewrites Engineering Context is REJECT", () => {
  const { root, base } = repoWithFix();
  writeFileSync(join(root, "context", "engineering-context.md"), "# Engineering Context\n\nlib-x 3 is fine now.\n");
  const head = commit(root, "fix + 'lesson'");
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "REJECT");
  assert.match(verdict.checks.find((c) => c.name === "protected_paths").detail, /engineering-context\.md/);
});

test("the same lesson as a proposal is accepted and never routed", () => {
  const { root, base } = repoWithFix();
  const rel = proposeWriteback({
    root,
    task: "CVE-1",
    layer: "engineering_context",
    title: "lib-y 2 drops the lib-x@^2 requirement",
    body: "Observed in the lib-y 2.0.0 changelog; would unblock a lib-x 3 migration.",
  });
  assert.match(rel, /^context\/proposed\/CVE-1-lib-y-2-drops/);
  const head = commit(root, "fix + proposal");
  assert.equal(verify({ repo: root, base, head }).overall, "VERIFIED");
  const packet = buildPacket({ root, ref: head, stage: "codegen", task: "task-contract.json" });
  assert.ok(!packet.sources.some((s) => s.path.startsWith("context/proposed/")));
});

test("a manifest that routes a proposal is refused", () => {
  const { root } = repoWithFix();
  const manifestPath = join(root, "context", "composite-context.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.source_registry.build_context.path = "context/proposed/CVE-1-x.md";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => buildPacket({ root, stage: "codegen", task: "task-contract.json" }), /proposed write-back/);
});
