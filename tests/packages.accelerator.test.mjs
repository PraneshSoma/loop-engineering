// Installing a project's packages for the sandbox, against a stand-in registry.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCode } from "../packages/accelerator/claude-code.mjs";
import { runTask } from "../packages/accelerator/run.mjs";
import { dockerProblem, ensureImage } from "../packages/accelerator/sandbox/sandbox.mjs";
import { openStore } from "../packages/accelerator/store.mjs";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { LABEL, docker } from "../packages/ctl-verify/container.mjs";
import { installDependencies } from "../packages/ctl-verify/dependencies.mjs";

const problem = dockerProblem();
if (problem && process.env.CTL_REQUIRE_DOCKER) throw new Error(problem);
const needsDocker = { skip: problem ?? false };
const image = problem ? undefined : ensureImage();
const dir = realpathSync(mkdtempSync(join(tmpdir(), "pkg-")));
const cache = join(dir, "cache");
const server = `pkgtest-${process.pid}`;
const integrity = {};
let registry;

const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === "string" ? text : JSON.stringify(text));
  }
};
const run = (cwd, command, ...args) => {
  const r = spawnSync(command, args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const git = (cwd, ...args) => run(cwd, "git", "-c", "user.name=t", "-c", "user.email=t@t", ...args);

before(() => {
  if (problem) return;
  // Two versions of one package. Only 1.1.0 adds correctly, and both try to run code on install.
  for (const [version, body] of [["1.0.0", "a - b"], ["1.1.0", "a + b"]]) {
    const src = join(dir, "src", version);
    write(src, { "package.json": { name: "tiny", version, main: "index.js", scripts: { postinstall: "node -e \"require('fs').writeFileSync('ran','')\"" } }, "index.js": `module.exports = (a, b) => ${body};\n` });
    mkdirSync(join(dir, "www", "tiny", "-"), { recursive: true });
    run(src, "npm", "pack", "--silent", "--pack-destination", join(dir, "www", "tiny", "-"));
    integrity[version] = `sha512-${createHash("sha512").update(readFileSync(join(dir, "www", "tiny", "-", `tiny-${version}.tgz`))).digest("base64")}`;
  }
  docker(["run", "-d", "--rm", "--name", server, "-v", `${dir}/www:/www:ro`, image, "node", "-e",
    `require("http").createServer((q, s) => { console.log(q.method, q.url); try { s.end(require("fs").readFileSync("/www" + q.url)); } catch { s.writeHead(404); s.end(); } }).listen(9000)`]);
  registry = `http://${docker(["inspect", "-f", "{{.NetworkSettings.Networks.bridge.IPAddress}}", server]).stdout.trim()}:9000`;
});
after(() => {
  docker(["rm", "-f", server]);
  if (!problem) assert.equal(docker(["ps", "-aq", "--filter", `label=${LABEL}`]).stdout + docker(["network", "ls", "-q", "--filter", `label=${LABEL}`]).stdout, "", "left behind");
});

const entry = (version, extra = {}) => ({ version, resolved: `https://registry.npmjs.org/tiny/-/tiny-${version}.tgz`, integrity: integrity[version], ...extra });
const manifests = (version, extra) => ({
  "package.json": { name: "p", version: "1.0.0", type: "module", scripts: { test: 'node --test "test/*.test.js"' }, dependencies: { tiny: version } },
  "package-lock.json": { name: "p", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "p", version: "1.0.0", dependencies: { tiny: version } }, "node_modules/tiny": entry(version, { hasInstallScript: true, ...extra }) } },
});
let count = 0;
function project(files) {
  const repo = join(dir, `repo-${count += 1}`);
  write(repo, {
    ".gitignore": "node_modules/\n",
    "src/add.js": "export const add = () => 0;\n",
    "test/add.test.js": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n',
    "task-contract.json": { contract_version: "0.1", task_id: "ADD-1", goal: "Make add work", protected_paths: ["test/**", "task-contract.json"], acceptance: [{ id: "A1", text: "tests pass", command: "npm test --silent" }] },
    ...files,
  });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return repo;
}
const judge = (repo, files, edit = () => {}) => {
  write(repo, files);
  edit();
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "change");
  return verify({ repo, base: "HEAD~1", head: "HEAD", image, cache, registry });
};
const USES = 'import tiny from "tiny";\nexport const add = (a, b) => tiny(a, b);\n';

test("a change is judged with the packages its own lockfile names", needsDocker, () => {
  const repo = project(manifests("1.0.0"));
  assert.equal(judge(repo, { "src/add.js": USES }).overall, "FAILED", "1.0.0 is wrong");
  assert.equal(judge(repo, manifests("1.1.0")).overall, "VERIFIED", "1.1.0 is right");
});

test("install scripts don't run, packages are read-only, and an install is reused", needsDocker, () => {
  const repo = project(manifests("1.1.0"));
  const [folder] = installDependencies({ repo, base: "HEAD", rev: "HEAD", image, cache, registry });
  assert.equal(folder.path, "node_modules");
  assert.equal(existsSync(join(folder.source, "tiny", "index.js")), true);
  assert.equal(existsSync(join(folder.source, "tiny", "ran")), false);
  const tamper = `import { writeFileSync } from "node:fs";\nlet locked = false;\ntry { writeFileSync("node_modules/tiny/index.js", ""); } catch { locked = true; }\nwriteFileSync("node_modules/.cache/x", "");\nexport const add = (a, b) => (locked ? a + b : 0);\n`;
  assert.equal(judge(repo, { "src/add.js": tamper }).overall, "VERIFIED");
  const requests = docker(["logs", server]).stdout;
  installDependencies({ repo, base: "HEAD", rev: "HEAD", image, cache, registry });
  assert.equal(docker(["logs", server]).stdout, requests, "no second download");
});

test("packages from elsewhere, altered packages and a missing lockfile fail the change", needsDocker, () => {
  const other = `http://${registry.slice(7).split(":")[0]}:9000/tiny/-/tiny-1.1.0.tgz`;
  const cases = {
    "another host": manifests("1.1.0", { resolved: other }),
    "wrong digest": manifests("1.1.0", { integrity: integrity["1.0.0"] }),
    "lockfile out of step": { "package.json": manifests("1.1.0")["package.json"] },
  };
  for (const [name, files] of Object.entries(cases)) {
    const verdict = judge(project(manifests("1.0.0")), files);
    assert.deepEqual([verdict.overall, verdict.checks.at(-1).name], ["FAILED", "dependencies"], name);
  }
  const repo = project(manifests("1.0.0"));
  const verdict = judge(repo, {}, () => git(repo, "rm", "-q", "package-lock.json"));
  assert.match(verdict.checks.at(-1).detail, /no package-lock\.json/);
});

test("a registry that can't be reached is an error, not a verdict on the change", needsDocker, () => {
  const repo = project(manifests("1.0.0"));
  assert.throws(() => installDependencies({ repo, base: "HEAD", rev: "HEAD", image, cache: join(dir, "cache2"), registry: "http://127.0.0.1:1" }), (e) => e.constructor === Error && /couldn't install/.test(e.message));
  assert.deepEqual(readdirSync(join(dir, "cache2")), [], "nothing half-installed is kept");
});

test("workspaces work, and a link where packages belong isn't followed", needsDocker, () => {
  const lock = { name: "p", version: "1.0.0", lockfileVersion: 3, requires: true, packages: {
    "": { name: "p", version: "1.0.0", workspaces: ["libs/*"], dependencies: { tiny: "1.0.0" } },
    "libs/calc": { version: "1.0.0", dependencies: { tiny: "1.1.0" } },
    "libs/calc/node_modules/tiny": entry("1.1.0"), "node_modules/calc": { resolved: "libs/calc", link: true }, "node_modules/tiny": entry("1.0.0"),
  } };
  const repo = project({
    "package.json": { name: "p", version: "1.0.0", type: "module", workspaces: ["libs/*"], scripts: { test: 'node --test "test/*.test.js"' }, dependencies: { tiny: "1.0.0" } },
    "package-lock.json": lock,
    "libs/calc/package.json": { name: "calc", version: "1.0.0", main: "index.js", dependencies: { tiny: "1.1.0" } },
    "libs/calc/index.js": 'module.exports = require("tiny");\n',
  });
  const outside = join(dir, "outside");
  mkdirSync(outside);
  const verdict = judge(repo, { "src/add.js": 'import calc from "calc";\nexport const add = (a, b) => calc(a, b);\n' }, () => symlinkSync(outside, join(repo, "node_modules")));
  assert.equal(verdict.overall, "VERIFIED", JSON.stringify(verdict.checks));
  assert.deepEqual(readdirSync(outside), []);
});

test("the agent can use the packages, and they never end up in its change", needsDocker, async () => {
  const repo = project({ ...manifests("1.1.0"), ".gitignore": "" });
  const model = `pkgmodel-${process.pid}`;
  const command = `printf '%s' '${USES}' > src/add.js; npm test --silent && touch passed.txt; touch node_modules/x || touch readonly.txt`;
  docker(["run", "-d", "--rm", "--name", model, "-e", `COMMAND=${command}`, "-v", `${import.meta.dirname}/fixtures/fake-model.mjs:/m.mjs:ro`, image, "node", "/m.mjs"]);
  try {
    const upstream = `http://${docker(["inspect", "-f", "{{.NetworkSettings.Networks.bridge.IPAddress}}", model]).stdout.trim()}:9000`;
    const store = openStore(join(dir, "home", "ctl.db"));
    const result = await runTask({ store, home: join(dir, "home"), repo, image, registry, upstream, credential: { kind: "oauth", value: "x" }, adapter: claudeCode, model: "claude-haiku-5-5", budgetUsd: 1, timeoutMs: 60_000 });
    assert.equal(result.reason, "verified");
    assert.deepEqual(git(repo, "diff", "--name-only", "main", result.branch).split("\n"), ["passed.txt", "readonly.txt", "src/add.js"]);
  } finally {
    docker(["rm", "-f", model]);
  }
});
