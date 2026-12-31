// Each check returns { name, status, detail }.
// status is one of PASS, FAIL, REJECT, INCONCLUSIVE, UNKNOWN.
// Inputs the agent could weaken (contract, pins, claims, acceptance tests) are read
// from the BASE revision. What the change actually does (lockfile, diff) is read at HEAD.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { matchesGlob } from "../../tools/lib/task-contract.mjs";
import { runInContainer } from "./container.mjs";
import { DependencyError, attach, installDependencies } from "./dependencies.mjs";
import { writeInside } from "./paths.mjs";
import { changedFiles, git, isAncestor, listFiles, sha256, show, showJson } from "./git.mjs";

// Files that change how an acceptance command runs without changing what it tests.
// Acceptance always runs with the BASE version of these.
const EXEC_CONFIG_FILES = [".npmrc"];

// The sanctioned write-back channel (tools/propose-writeback.mjs). Proposals here are never
// routed into a packet, so writing one is allowed in every task's scope.
const WRITEBACK_PATHS = ["context/proposed/**"];

const TEST_LOG = join(import.meta.dirname, "test-log.mjs");
const TIMEOUT_MS = 120_000;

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

// The contract's scope is enforced, not just advisory: a change outside scope.paths can
// quietly alter code an acceptance test depends on. Protected paths are reported above.
export function checkScope({ repo, base, head, contract }) {
  if (!contract.scope?.paths?.length) return [];
  const scope = [...contract.scope.paths, ...WRITEBACK_PATHS];
  const globs = contract.protected_paths ?? [];
  const outside = changedFiles(repo, base, head).filter(
    (path) => !scope.some((glob) => matchesGlob(path, glob)) && !globs.some((glob) => matchesGlob(path, glob)),
  );
  return [
    outside.length
      ? { name: "scope", status: "FAIL", detail: `change edits files outside the task's scope: ${outside.join(", ")}` }
      : { name: "scope", status: "PASS", detail: `every changed file is within ${scope.length} scope glob(s)` },
  ];
}

// npm scripts and npm config decide what an acceptance command actually runs. If the change
// edits them, the agent edited its own judge, even though no protected file was touched.
// Existing scripts and their pre/post hooks count; brand-new unrelated scripts do not.
export function checkExecConfig({ repo, base, head }) {
  const baseScripts = showJson(repo, base, "package.json")?.scripts ?? {};
  let headScripts = {};
  try {
    headScripts = showJson(repo, head, "package.json")?.scripts ?? {};
  } catch {
    return [{ name: "exec_config", status: "REJECT", detail: "package.json at head is not valid JSON" }];
  }
  const guarded = Object.keys(baseScripts).flatMap((name) => [name, `pre${name}`, `post${name}`]);
  const changed = guarded.filter((name) => baseScripts[name] !== headScripts[name]).map((name) => `scripts.${name}`);
  for (const file of EXEC_CONFIG_FILES) {
    if (show(repo, base, file) !== show(repo, head, file)) changed.push(file);
  }
  return [
    changed.length
      ? { name: "exec_config", status: "REJECT", detail: `change edits how acceptance commands run: ${changed.join(", ")}` }
      : { name: "exec_config", status: "PASS", detail: `${Object.keys(baseScripts).length} script(s) and npm config unchanged` },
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
// A contract can require the packet, so a run without one is never silently judged
// without a drift check. A packet must come from a commit in head's history.
export function checkDrift({ repo, head, contract, packet }) {
  if (!packet) {
    return contract?.require_packet
      ? [{ name: "context_drift", status: "INCONCLUSIVE", detail: "the contract requires a context packet and none was given" }]
      : [];
  }
  if (packet.status !== "ok") {
    return [{ name: "context_drift", status: "INCONCLUSIVE", detail: `packet status is ${packet.status ?? "missing"}` }];
  }
  if (!isAncestor(repo, packet.revision?.commit, head)) {
    return [{ name: "context_drift", status: "INCONCLUSIVE", detail: `packet built at ${packet.revision?.commit ?? "an unknown commit"}, which is not in head's history` }];
  }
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

const isPlainFile = (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

// One revision checked out, with every protected file, npm script and npm config from BASE.
function prepareTree({ repo, base, rev, contract, worktree }) {
  git(repo, ["worktree", "add", "--detach", "-q", worktree, rev]);
  const globs = contract.protected_paths ?? [];
  for (const path of listFiles(repo, base).filter((p) => globs.some((g) => matchesGlob(p, g)))) {
    writeInside(worktree, path, show(repo, base, path));
  }
  const basePkgText = show(repo, base, "package.json");
  const pkgPath = join(worktree, "package.json");
  if (basePkgText !== undefined) {
    let pkg;
    try {
      pkg = isPlainFile(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : undefined;
    } catch {
      pkg = undefined;
    }
    if (pkg) {
      pkg.scripts = JSON.parse(basePkgText).scripts;
      writeInside(worktree, "package.json", `${JSON.stringify(pkg, null, 2)}\n`);
    } else {
      writeInside(worktree, "package.json", basePkgText);
    }
  }
  for (const file of EXEC_CONFIG_FILES) {
    const baseText = show(repo, base, file);
    if (baseText === undefined) rmSync(join(worktree, file), { recursive: true, force: true });
    else writeInside(worktree, file, baseText);
  }
}

// Runs one command and lists the node:test tests it finished. `tests` is empty for other test
// runners, and `counted` is false when the project sets its own reporter: ours would clash.
function runCommand({ command, worktree, dir, scripts, image, packages }) {
  const out = join(dir, "out");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  const log = join(out, "tests.ndjson");
  const counted = !/--test-reporter/.test(`${command} ${JSON.stringify(scripts)}`);
  const env = image ? { HOME: "/tmp", TMPDIR: "/tmp", CI: "1" } : acceptanceEnv(dir);
  if (counted) Object.assign(env, { CTL_TEST_LOG: log, NODE_OPTIONS: `--test-reporter=${pathToFileURL(TEST_LOG).href}` });
  const status = image
    ? runInContainer({ image, command, worktree, writable: [out], readable: [TEST_LOG], extra: attach(packages, worktree), env, timeoutMs: TIMEOUT_MS })
    : spawnSync("sh", ["-c", command], { cwd: worktree, encoding: "utf8", timeout: TIMEOUT_MS, env }).status;
  const root = realpathSync(worktree);
  // The code under test can write this file, so a link, a pipe or nonsense in it counts as no tests.
  let tests = [];
  try {
    if (isPlainFile(log)) {
      tests = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => {
        const { file, ...rest } = JSON.parse(line);
        return { file: file ? relative(root, realpathSync(file)) : "", ...rest };
      });
    }
  } catch {
    tests = [];
  }
  return { status, tests };
}

const key = (t) => `${t.file} > ${t.name}`;
const tally = (tests) => {
  const counts = new Map();
  for (const t of tests) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1);
  return counts;
};

// Acceptance commands run against HEAD, with every protected file restored from BASE,
// so an agent cannot pass by editing the tests that judge it. The same commands also run on
// BASE, pass or fail, to list the protected tests: each must report a pass at HEAD.
export function checkAcceptance({ repo, base, head, contract, image, cache, registry }) {
  const criteria = (contract.acceptance ?? []).filter((a) => a.command);
  if (!criteria.length) return [];
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ctl-verify-")));
  const trees = { base: join(dir, "base"), head: join(dir, "wt") };
  const globs = contract.protected_paths ?? [];
  const scripts = showJson(repo, base, "package.json")?.scripts ?? {};
  const packages = { base: [], head: [] };
  try {
    if (image) {
      const install = (rev) => installDependencies({ repo, base, rev, image, registry, cache: cache ?? join(dir, "packages") });
      packages.base = install(base);
      try {
        packages.head = install(head);
      } catch (error) {
        if (!(error instanceof DependencyError)) throw error;
        return [{ name: "dependencies", status: "FAIL", detail: error.message }];
      }
    }
    prepareTree({ repo, base, rev: base, contract, worktree: trees.base });
    prepareTree({ repo, base, rev: head, contract, worktree: trees.head });
    return criteria.map(({ id, text, command }) => {
      const name = `acceptance:${id}`;
      // A file that ends early or fails to load reports itself as one test, named after its path.
      const expected = tally(runCommand({ command, worktree: trees.base, dir, scripts, image, packages: packages.base }).tests
        .filter((t) => !t.skipped && t.name !== t.file && globs.some((g) => matchesGlob(t.file, g))));
      const { status, tests } = runCommand({ command, worktree: trees.head, dir, scripts, image, packages: packages.head });
      if (status !== 0) return { name, status: "FAIL", detail: `${text}: exit ${status ?? "timeout"}` };
      const passed = tally(tests.filter((t) => t.passed && !t.skipped));
      const missing = [...expected].filter(([k, n]) => (passed.get(k) ?? 0) < n).map(([k]) => k);
      if (missing.length) return { name, status: "FAIL", detail: `${text}: exit 0, but these protected tests never reported a pass: ${missing.join(", ")}` };
      const total = [...expected.values()].reduce((a, b) => a + b, 0);
      return { name, status: "PASS", detail: `${text} (${total ? `${total} protected test(s) ran` : "exit code only"})` };
    });
  } finally {
    // Delete first, then prune: git shouldn't read a tree that code under test could write to.
    rmSync(dir, { recursive: true, force: true });
    git(repo, ["worktree", "prune"], { allowFail: true });
  }
}

// Code the agent wrote runs here, so it gets an allow-listed environment: no API keys,
// tokens or npm_* settings from the caller, and a throwaway HOME. This also drops an
// inherited NODE_TEST_CONTEXT, which would make a nested `node --test` exit 0 on failure.
// Without an image it is not a sandbox: the network and the filesystem are still reachable (CH-03).
// Either way, code written to attack the verifier could still forge the test log.
function acceptanceEnv(dir) {
  const home = join(dir, "home");
  const tmp = join(dir, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const env = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmp,
    CI: "1",
    npm_config_cache: join(home, ".npm"),
    npm_config_update_notifier: "false",
  };
  for (const name of ["LANG", "LC_ALL"]) if (process.env[name]) env[name] = process.env[name];
  return env;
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
