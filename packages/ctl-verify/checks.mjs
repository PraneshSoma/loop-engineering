// Each check returns { name, status, detail }.
// status is one of PASS, FAIL, REJECT, INCONCLUSIVE, UNKNOWN.
// Inputs the agent could weaken (contract, pins, claims, acceptance tests) are read
// from the BASE revision. What the change actually does (lockfile, diff) is read at HEAD.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { matchesGlob } from "../../tools/lib/task-contract.mjs";
import { changedFiles, git, listFiles, sha256, show, showJson } from "./git.mjs";

const majorOf = (version) => Number(String(version).replace(/^[^\d]*/, "").split(".")[0]);

// Every resolved copy of a package, including nested ones a transitive bump would add.
function lockfileCopies(lock, name) {
  return Object.entries(lock?.packages ?? {})
    .filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`))
    .map(([key, entry]) => ({ key, version: entry.version, dependencies: entry.dependencies ?? {} }));
}

export function checkPins({ repo, head, contract }) {
  const pins = contract.pins ?? [];
  if (!pins.length) return [];
  const lock = showJson(repo, head, "package-lock.json");
  return pins.map((pin) => {
    const name = `pin:${pin.pin_id}`;
    if (pin.verifier.kind !== "npm-major") return { name, status: "UNKNOWN", detail: `unsupported verifier ${pin.verifier.kind}` };
    if (!lock) return { name, status: "UNKNOWN", detail: "package-lock.json missing at head" };
    const copies = lockfileCopies(lock, pin.verifier.package);
    if (!copies.length) return { name, status: "UNKNOWN", detail: `${pin.verifier.package} not found in lockfile` };
    const violations = copies.filter((c) => majorOf(c.version) !== pin.verifier.major);
    return violations.length
      ? { name, status: "FAIL", detail: `${pin.constraint ?? pin.pin_id}: ${violations.map((v) => `${v.key}@${v.version}`).join(", ")}` }
      : { name, status: "PASS", detail: `${copies.length} copy(ies) on major ${pin.verifier.major}` };
  });
}

export function checkProtectedPaths({ repo, base, head, contract }) {
  const globs = contract.protected_paths ?? [];
  const touched = changedFiles(repo, base, head).filter((path) => globs.some((glob) => matchesGlob(path, glob)));
  return [
    touched.length
      ? { name: "protected_paths", status: "REJECT", detail: `change touches protected paths: ${touched.join(", ")}` }
      : { name: "protected_paths", status: "PASS", detail: `${globs.length} protected glob(s) untouched` },
  ];
}

// Claims in Engineering Context that can be checked mechanically. A false claim means
// the context the agent relied on no longer matches reality: a human must re-review it.
export function checkClaims({ repo, base, head }) {
  const claims = showJson(repo, base, "context/claims.json")?.claims ?? [];
  if (!claims.length) return [];
  const lock = showJson(repo, head, "package-lock.json");
  return claims.map((claim) => {
    const name = `claim:${claim.id}`;
    if (claim.check?.kind !== "npm-dependency-major") return { name, status: "UNKNOWN", detail: "no mechanical check" };
    if (!lock) return { name, status: "UNKNOWN", detail: "package-lock.json missing at head" };
    const [copy] = lockfileCopies(lock, claim.check.package).filter((c) => c.key === `node_modules/${claim.check.package}`);
    const range = copy?.dependencies[claim.check.dependency];
    if (!range) return { name, status: "FAIL", detail: `stale: ${claim.check.package} no longer depends on ${claim.check.dependency}` };
    return majorOf(range) === claim.check.major
      ? { name, status: "PASS", detail: `${claim.check.package} still requires ${claim.check.dependency}@${range}` }
      : { name, status: "FAIL", detail: `stale: "${claim.text}" but ${claim.check.package} now requires ${claim.check.dependency}@${range}` };
  });
}

// The packet the agent worked from vs. the context at head: if context moved underneath
// the agent (an upstream change), the attempt was made against stale context.
export function checkDrift({ repo, head, packet }) {
  if (!packet) return [];
  const drifted = (packet.sources ?? []).filter((source) => {
    const content = show(repo, head, source.path);
    return content === undefined || sha256(content) !== source.sha256;
  });
  return [
    drifted.length
      ? { name: "context_drift", status: "FAIL", detail: `context changed since the agent's packet: ${drifted.map((s) => s.path).join(", ")}` }
      : { name: "context_drift", status: "PASS", detail: `${packet.sources?.length ?? 0} packet source(s) unchanged at head` },
  ];
}

// Pulls the agent made outside its packet must carry a recorded reason.
export function checkPulls({ contract, packet, pulls }) {
  if (pulls === undefined) {
    return contract.require_pull_log
      ? [{ name: "pull_log", status: "INCONCLUSIVE", detail: "no pull log (hooks disabled or not installed)" }]
      : [];
  }
  const allowed = new Set([...(packet?.sources ?? []).map((s) => s.path), ...(contract.scope?.paths ?? [])]);
  const reasoned = new Set(pulls.filter((p) => p.path && p.reason).map((p) => p.path));
  const unreasoned = pulls.filter((p) => p.path && !allowed.has(p.path) && !reasoned.has(p.path));
  return [
    unreasoned.length
      ? { name: "pull_log", status: "INCONCLUSIVE", detail: `reads outside the packet without a reason: ${[...new Set(unreasoned.map((p) => p.path))].join(", ")}` }
      : { name: "pull_log", status: "PASS", detail: `${pulls.length} pull(s), all in scope or reasoned` },
  ];
}

// Acceptance commands run against HEAD, with every protected file restored from BASE,
// so an agent cannot pass by editing the tests that judge it.
export function checkAcceptance({ repo, base, head, contract }) {
  const criteria = (contract.acceptance ?? []).filter((a) => a.command);
  if (!criteria.length) return [];
  const dir = mkdtempSync(join(tmpdir(), "ctl-verify-"));
  const worktree = join(dir, "wt");
  git(repo, ["worktree", "add", "--detach", "-q", worktree, head]);
  try {
    const globs = contract.protected_paths ?? [];
    for (const path of listFiles(repo, base).filter((p) => globs.some((g) => matchesGlob(p, g)))) {
      const target = join(worktree, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, show(repo, base, path));
    }
    // A clean environment: an inherited NODE_TEST_CONTEXT would make a nested
    // `node --test` report to our runner and exit 0 even when its tests fail.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    return criteria.map((criterion) => {
      const result = spawnSync("sh", ["-c", criterion.command], { cwd: worktree, encoding: "utf8", timeout: 120_000, env });
      return {
        name: `acceptance:${criterion.id}`,
        status: result.status === 0 ? "PASS" : "FAIL",
        detail: result.status === 0 ? criterion.text : `${criterion.text}: exit ${result.status ?? "timeout"}`,
      };
    });
  } finally {
    git(repo, ["worktree", "remove", "--force", worktree], { allowFail: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

// Ported from AOP verification-engine: no checks is never a pass.
export function aggregate(checks) {
  if (!checks.length) return "INCONCLUSIVE";
  const statuses = new Set(checks.map((c) => c.status));
  if (statuses.has("REJECT")) return "REJECT";
  if (statuses.has("FAIL")) return "FAILED";
  if (statuses.has("UNKNOWN") || statuses.has("INCONCLUSIVE")) return "INCONCLUSIVE";
  return "VERIFIED";
}
