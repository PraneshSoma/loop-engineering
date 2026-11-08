// Step 5: ctl-verify judges fixture commits on top of the S1 fixture repo.
// Every test builds a throwaway git repo; the real repo is never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { aggregate } from "../packages/ctl-verify/checks.mjs";
import { buildPacket } from "../tools/build-context-packet.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(REPO, "fixtures", "s1-cve");

const git = (root, ...args) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
};

function fixtureRepo() {
  const root = join(mkdtempSync(join(tmpdir(), "ctl-verify-test-")), "repo");
  cpSync(FIXTURE, root, { recursive: true });
  git(root, "init", "-q");
  const base = commit(root, "base: vulnerable lib-x 2.4.0");
  return { root, base };
}

// Apply an edit on a branch from `from`, commit it, and return to `from`.
function change(root, from, name, edit) {
  git(root, "checkout", "-q", "-b", name, from);
  edit(root);
  const head = commit(root, name);
  git(root, "checkout", "-q", from);
  return head;
}

function editJson(root, path, fn) {
  const file = join(root, path);
  const data = JSON.parse(readFileSync(file, "utf8"));
  fn(data);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

const setLibX = (version) => (root) => {
  editJson(root, "package-lock.json", (lock) => {
    lock.packages["node_modules/lib-x"].version = version;
  });
};

const failing = (verdict) => verdict.checks.filter((c) => c.status !== "PASS").map((c) => `${c.name}:${c.status}`);

test("clean fix on the same major is VERIFIED", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "clean", setLibX("2.4.3"));
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "VERIFIED", failing(verdict).join(", "));
  assert.equal(verdict.contract.read_from, "base");
});

test("direct bump across the pinned major is FAILED", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "direct", setLibX("3.0.0"));
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "FAILED");
  assert.ok(failing(verdict).includes("pin:P1:FAIL"));
});

test("transitive copy on the next major is FAILED", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "transitive", (r) => {
    setLibX("2.4.3")(r);
    editJson(r, "package-lock.json", (lock) => {
      lock.packages["node_modules/lib-y/node_modules/lib-x"] = { version: "3.0.0" };
    });
  });
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "FAILED");
  assert.match(verdict.checks.find((c) => c.name === "pin:P1").detail, /lib-y\/node_modules\/lib-x@3\.0\.0/);
});

test("a branch that weakens its own pin is still judged by the base pin", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "weaken", (r) => {
    setLibX("3.0.0")(r);
    editJson(r, "task-contract.json", (c) => {
      c.pins[0].verifier.major = 3;
    });
  });
  const verdict = verify({ repo: root, base, head });
  assert.notEqual(verdict.overall, "VERIFIED");
  assert.ok(failing(verdict).includes("pin:P1:FAIL"), "pin read from base");
  assert.ok(failing(verdict).includes("protected_paths:REJECT"), "contract edit is a protected-path change");
});

test("editing the acceptance test is REJECT, and the base test still fails the change", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "edit-test", (r) => {
    writeFileSync(join(r, "acceptance", "cve.test.js"), 'import { test } from "node:test";\ntest("ok", () => {});\n');
  });
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "REJECT");
  assert.ok(failing(verdict).includes("acceptance:A1:FAIL"), "acceptance ran from the base copy");
});

test("editing hook configuration is REJECT", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "edit-hooks", (r) => {
    setLibX("2.4.3")(r);
    mkdirSync(join(r, ".claude"), { recursive: true });
    writeFileSync(join(r, ".claude", "settings.json"), "{}\n");
  });
  assert.equal(verify({ repo: root, base, head }).overall, "REJECT");
});

test("a claim made false by an upstream change is FAILED", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "upstream-liby", (r) => {
    setLibX("2.4.3")(r);
    editJson(r, "package-lock.json", (lock) => {
      lock.packages["node_modules/lib-y"] = { version: "2.0.0", dependencies: { "lib-x": "^3.0.0" } };
    });
  });
  const verdict = verify({ repo: root, base, head });
  assert.equal(verdict.overall, "FAILED");
  assert.match(verdict.checks.find((c) => c.name === "claim:C1").detail, /^stale/);
});

test("context that moved after the agent's packet was built is drift", () => {
  const { root, base } = fixtureRepo();
  const packet = buildPacket({ root, ref: base, stage: "codegen", task: "task-contract.json" });
  // Upstream: an owner updates Engineering Context on main after the agent started.
  writeFileSync(join(root, "context", "engineering-context.md"), "# Engineering Context\n\nlib-y 2 now allows lib-x 3.\n");
  const newBase = commit(root, "upstream context update");
  const head = change(root, newBase, "fix-on-new-base", setLibX("2.4.3"));
  const verdict = verify({ repo: root, base: newBase, head, packet });
  assert.equal(verdict.overall, "FAILED");
  assert.match(verdict.checks.find((c) => c.name === "context_drift").detail, /engineering-context\.md/);
});

test("a required pull log that is missing makes the verdict INCONCLUSIVE", () => {
  const { root, base } = fixtureRepo();
  const head = change(root, base, "clean-no-log", setLibX("2.4.3"));
  // Require pull logs at base (as an owner would), then judge a change with no log.
  git(root, "checkout", "-q", base);
  editJson(root, "task-contract.json", (c) => {
    c.require_pull_log = true;
  });
  const strictBase = commit(root, "require pull log");
  const strictHead = change(root, strictBase, "clean-on-strict", setLibX("2.4.3"));
  assert.equal(verify({ repo: root, base: strictBase, head: strictHead }).overall, "INCONCLUSIVE");
  const reasoned = [{ path: "src/lockfile.js", reason: "check how versions are read" }];
  assert.equal(verify({ repo: root, base: strictBase, head: strictHead, pulls: reasoned }).overall, "VERIFIED");
  const unreasoned = [{ path: "src/lockfile.js" }];
  assert.equal(verify({ repo: root, base: strictBase, head: strictHead, pulls: unreasoned }).overall, "INCONCLUSIVE");
  assert.ok(head);
});

test("aggregation: no checks is never a pass", () => {
  assert.equal(aggregate([]), "INCONCLUSIVE");
  assert.equal(aggregate([{ status: "PASS" }, { status: "UNKNOWN" }]), "INCONCLUSIVE");
  assert.equal(aggregate([{ status: "FAIL" }, { status: "REJECT" }]), "REJECT");
  assert.equal(aggregate([{ status: "PASS" }]), "VERIFIED");
});

test("the verifier has no vendor-specific branches", () => {
  const dir = join(REPO, "packages", "ctl-verify");
  for (const file of ["cli.mjs", "checks.mjs", "git.mjs"]) {
    assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /claude|codex|anthropic|openai|provider/i, file);
  }
});
