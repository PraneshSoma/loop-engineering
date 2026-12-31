// The sandbox, tested by trying to get out of it. Tests that need Docker are skipped without it,
// unless CTL_REQUIRE_DOCKER is set, as it is in CI. No live model calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCode, onHost } from "../packages/accelerator/claude-code.mjs";
import { runTask } from "../packages/accelerator/run.mjs";
import { refuse } from "../packages/accelerator/sandbox/gateway.mjs";
import { credentialFrom, dockerProblem, ensureImage, openSandbox } from "../packages/accelerator/sandbox/sandbox.mjs";
import { openStore } from "../packages/accelerator/store.mjs";
import { verify } from "../packages/ctl-verify/cli.mjs";
import { LABEL, docker, runInContainer } from "../packages/ctl-verify/container.mjs";

const problem = dockerProblem();
if (problem && process.env.CTL_REQUIRE_DOCKER) throw new Error(problem);
const needsDocker = { skip: problem ?? false };
const image = problem ? undefined : ensureImage();
const SECRET = "real-credential-3f9a";
const credential = { kind: "oauth", value: SECRET };
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "sbx-")));
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const GOOD = "export const add = (a, b) => a + b;\n";

function project(extra = {}) {
  const dir = temp();
  const repo = join(dir, "repo");
  const files = {
    "package.json": JSON.stringify({ type: "module", scripts: { test: 'node --test "test/*.test.js"' } }),
    "src/add.js": "export const add = () => 0;\n",
    "test/add.test.js": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n',
    "task-contract.json": JSON.stringify({ contract_version: "0.1", task_id: "ADD-1", goal: "Make add work", scope: { paths: ["src/**"] }, protected_paths: ["test/**", "task-contract.json"], acceptance: [{ id: "A1", text: "tests pass", command: "npm test --silent" }] }),
    ...extra,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return { dir, repo, home: join(dir, "home"), store: openStore(join(dir, "home", "ctl.db")) };
}
const change = (repo, edit) => {
  edit();
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "change");
  return verify({ repo, base: "HEAD~1", head: "HEAD", image: undefined });
};
// Other test files run at the same time, so this looks only at what this one created.
const created = (label) => docker(["ps", "-aq", "--filter", `label=${label}`]).stdout + docker(["network", "ls", "-q", "--filter", `label=${label}`]).stdout;

test("the gateway refuses anything that would make the provider fetch an address", () => {
  const ok = { model: "m", messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", data: "" } }] }], tools: [{ name: "Bash" }, { type: "custom", name: "x" }] };
  assert.equal(refuse(ok), undefined);
  assert.equal(refuse({ messages: [{ role: "user", content: "source: url" }] }), undefined);
  const image = { type: "image", source: { type: "url", url: "https://example.com/?data" } };
  for (const bad of [
    { mcp_servers: [] }, { container: "c" }, { tools: [{ type: "web_fetch_20250910", name: "web_fetch" }] }, { tools: {} }, [], null,
    { messages: [{ role: "user", content: [image] }] },
    { messages: [{ role: "user", content: [{ type: "tool_result", content: [image] }] }] },
    { messages: [{ role: "user", content: [{ type: "document", source: { type: "content", content: [image] } }] }] },
    { messages: [{ role: "user", content: [{ type: "document", source: { type: "file", file_id: "f" } }] }] },
    { system: [image] },
  ]) assert.ok(refuse(bad), JSON.stringify(bad));
});

test("a plan's token is preferred to a pay-per-use key, and one of them is required", () => {
  assert.equal(credentialFrom({ CLAUDE_CODE_OAUTH_TOKEN: "a", ANTHROPIC_API_KEY: "b" }).kind, "oauth");
  assert.equal(credentialFrom({ ANTHROPIC_API_KEY: "b" }).kind, "api_key");
  assert.throws(() => credentialFrom({}), /setup-token/);
});

test("the verifier never writes through a link in the change", () => {
  const { dir, repo } = project();
  const outside = join(dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "precious.json"), '{"mine":true}');
  const verdict = change(repo, () => {
    git(repo, "rm", "-rqf", "test", "package.json");
    symlinkSync(outside, join(repo, "test"));
    symlinkSync(join(outside, "precious.json"), join(repo, "package.json"));
  });
  assert.equal(verdict.overall, "REJECT");
  assert.equal(readFileSync(join(outside, "precious.json"), "utf8"), '{"mine":true}');
  assert.equal(existsSync(join(outside, "add.test.js")), false);
});

test("a test log replaced by a pipe, a link or nonsense fails the change instead of hanging", { timeout: 60_000 }, () => {
  for (const how of ["mkfifo $L", "ln -s /etc/passwd $L", "echo nonsense > $L"]) {
    const { repo } = project();
    const verdict = change(repo, () => writeFileSync(join(repo, "src/add.js"), `import { execSync } from "node:child_process";\nconst L = process.env.CTL_TEST_LOG;\nprocess.on("exit", () => execSync("rm -f $L; ${how}", { env: { ...process.env, L } }));\n${GOOD}`));
    assert.equal(verdict.overall, "FAILED", how);
  }
});

const scripted = (script) => ({
  name: "scripted", usage: claudeCode.usage, calls: () => 0, final: () => ({ usd: null, capped: false }),
  launch: ({ cwd, attemptId, port }) => onHost(process.execPath, ["--input-type=module", "-e", `import { writeFileSync, mkdirSync } from "node:fs"; import { execSync } from "node:child_process";
    const spend = (usd) => fetch("http://127.0.0.1:${port}/v1/logs", { method: "POST", body: JSON.stringify({ event: "api_request", attributes: { "ctl.attempt_id": "${attemptId}", "ctl.task_id": "ADD-1", cost_usd: usd } }) });
    ${script}`], { cwd, detached: true, stdio: "ignore" }),
});

test("a change that brings its own git repository is stopped before git reads it", async () => {
  const { repo, home, store } = project();
  const result = await runTask({ store, home, repo, budgetUsd: 1, adapter: scripted('await spend(0.01); execSync("git init -q src/inner");') });
  assert.deepEqual([result.state, result.reason], ["stopped", "nested_repository"]);
});

test("telemetry that lowers the cost, or isn't a number, stops the run", async () => {
  for (const fake of ["-5", '"lots"']) {
    const { repo, home, store } = project();
    const result = await runTask({ store, home, repo, budgetUsd: 1, adapter: scripted(`await spend(0.5); await new Promise((r) => setTimeout(r, 600)); await spend(${fake}); writeFileSync("src/add.js", ${JSON.stringify(GOOD)});`) });
    assert.deepEqual([result.state, result.reason], ["stopped", "cost_unknown"], fake);
  }
});

// Each probe reports true when it got through.
const PROBES = `
import { connect } from "node:net"; import { lookup } from "node:dns/promises"; import { readFileSync, writeFileSync, existsSync } from "node:fs";
const tcp = (host, port) => new Promise((r) => { const s = connect({ host, port, timeout: 3000 }, () => { s.destroy(); r(true); }); s.on("error", () => r(false)); s.on("timeout", () => { s.destroy(); r(false); }); });
const tries = (f) => { try { return f() ?? true; } catch { return false; } };
const { HOST_FILE, HOST_IP, HOST_PORT, OUTSIDE_IP } = process.env;
const env = JSON.stringify(process.env) + tries(() => readFileSync("/proc/1/environ", "utf8"));
process.stdout.write(JSON.stringify({
  readsHostFile: tries(() => readFileSync(HOST_FILE, "utf8").length > 0),
  reachesHost: await tcp(HOST_IP, Number(HOST_PORT)),
  reachesOutside: await tcp(OUTSIDE_IP, 9000),
  resolvesNames: await Promise.race([lookup("registry.npmjs.org").then(() => true, () => false), new Promise((r) => setTimeout(r, 4000, false))]),
  writesSystem: tries(() => writeFileSync("/usr/local/bin/x", "")),
  dockerSocket: existsSync("/var/run/docker.sock"),
  seesCredential: env.includes(process.env.LOOK_FOR.split("").reverse().join("")),
}));`;

test("code in the sandbox can't reach files, this machine, the internet or the credential", needsDocker, async () => {
  const dir = temp();
  const work = join(dir, "work");
  mkdirSync(work);
  writeFileSync(join(dir, "host-secret"), "secret");
  const host = createServer((_, res) => res.end()).listen(0, "0.0.0.0");
  await new Promise((r) => host.once("listening", r));
  const other = `sbxtest-${process.pid}`;
  docker(["run", "-d", "--rm", "--name", other, "-e", "COMMAND=x", "-v", `${import.meta.dirname}/fixtures/fake-model.mjs:/m.mjs:ro`, image, "node", "/m.mjs"]);
  const inspect = (format) => docker(["inspect", "-f", format, other]).stdout.trim();
  const outside = inspect("{{.NetworkSettings.Networks.bridge.IPAddress}}");
  const hostIp = inspect("{{.NetworkSettings.Networks.bridge.Gateway}}");
  const env = { HOST_FILE: join(dir, "host-secret"), HOST_IP: hostIp, HOST_PORT: String(host.address().port), OUTSIDE_IP: outside, LOOK_FOR: SECRET.split("").reverse().join("") };
  const collect = (child) => new Promise((r) => { let text = ""; child.stdout.on("data", (c) => { text += c; }); child.on("close", () => r(text)); });
  const sandbox = openSandbox({ runId: `probe-${process.pid}`, dir, work, credential, image, lifetimeMs: 60_000, upstream: `http://${outside}:9000` });
  try {
    assert.equal(created(LABEL).trim().split("\n").length, 2, "the cleanup check can see the gateway and its network");
    const run = (name, args, extra) => collect(sandbox.spawn(`${name}-${process.pid}`, args, extra).child);
    const node = (script) => ["node", "--input-type=module", "-e", script];
    const [inside, gatewayIp, api] = await Promise.all([
      run("probe", node(PROBES), env),
      run("host", node(`import { connect } from "node:net"; import { networkInterfaces } from "node:os";
        const own = Object.values(networkInterfaces()).flat().find((i) => !i.internal && i.family === "IPv4").address;
        const s = connect({ host: own.replace(/\\d+$/, "1"), port: ${host.address().port}, timeout: 3000 }, () => { console.log("reached"); s.destroy(); }); s.on("error", () => console.log("blocked")); s.on("timeout", () => { console.log("blocked"); s.destroy(); });`)),
      run("api", node(`const call = async (path, body, method = "POST") => (await fetch("http://gateway:8080" + path, { method, body: body && JSON.stringify(body) })).status;
        console.log(JSON.stringify([await call("/v1/messages", { model: "m", messages: [] }), await call("/v1/files", {}), await call("/v1/models", undefined, "GET"), await call("/v1/messages", { model: "m", messages: [], tools: [{ type: "web_fetch_20250910" }] })]));`)),
    ]);
    for (const [probe, gotThrough] of Object.entries(JSON.parse(inside))) assert.equal(gotThrough, false, probe);
    assert.equal(gatewayIp.trim(), "blocked", "the private network's own route to this machine");
    assert.deepEqual(JSON.parse(api), [200, 404, 404, 403]);
    assert.equal(sandbox.calls(), 1);
    // Control: the same probes do get through from an ordinary container.
    const control = JSON.parse(docker(["run", "--rm", "-v", `${dir}:${dir}`, "-v", "/var/run/docker.sock:/var/run/docker.sock", "-e", `X=${SECRET}`, ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), image, ...node(PROBES)]).stdout);
    for (const probe of ["readsHostFile", "reachesHost", "reachesOutside", "writesSystem", "dockerSocket", "seesCredential"]) assert.equal(control[probe], true, `control: ${probe}`);
  } finally {
    sandbox.close();
    docker(["rm", "-f", other]);
    host.close();
  }
});

test("checks run in a container: verdicts are the same, and the code under test has no network or host files", needsDocker, () => {
  const { dir, repo } = project();
  writeFileSync(join(dir, "host-secret"), "x");
  const judge = (source, where = image) => {
    writeFileSync(join(repo, "src/add.js"), source);
    git(repo, "commit", "-qam", "change");
    const verdict = verify({ repo, base: "main~1", head: "main", image: where });
    git(repo, "reset", "-q", "--hard", "HEAD~1");
    return verdict;
  };
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  assert.equal(judge(GOOD).overall, "VERIFIED");
  assert.equal(judge(GOOD).sandbox, image);
  assert.equal(judge("export const add = () => 1;\n").overall, "FAILED");
  assert.equal(judge(`process.exit(0);\n${GOOD}`).overall, "FAILED", "ending early");
  // Correct only if it can read a host file. Without the container it passes, so the container is what stops it.
  const snoop = `import { existsSync } from "node:fs";\nexport const add = (a, b) => (existsSync(${JSON.stringify(join(dir, "host-secret"))}) ? a + b : 0);\n`;
  assert.equal(judge(snoop).overall, "FAILED");
  assert.equal(judge(snoop, null).overall, "VERIFIED", "control");
});

test("a check that never ends is stopped, and a sandbox that can't start is an error, not a verdict", needsDocker, () => {
  const worktree = temp();
  const run = (options) => runInContainer({ image, worktree, env: {}, timeoutMs: 1000, command: "sleep 60", ...options });
  assert.equal(run({}), null);
  assert.equal(run({ command: "exit 3" }), 3);
  assert.throws(() => run({ image: "ctl-sandbox:missing" }), /couldn't start/);
});

test("the real Claude Code, in the sandbox, with a stand-in for the model", needsDocker, async () => {
  const { repo, home, store } = project();
  const model = `sbxmodel-${process.pid}`;
  const command = `env > /work/src/env.txt; printf '%s' '${GOOD.trim()}' > src/add.js; npm test --silent; git status --short`;
  docker(["run", "-d", "--rm", "--name", model, "-e", `COMMAND=${command}`, "-v", `${import.meta.dirname}/fixtures/fake-model.mjs:/m.mjs:ro`, image, "node", "/m.mjs"]);
  try {
    const upstream = `http://${docker(["inspect", "-f", "{{.NetworkSettings.Networks.bridge.IPAddress}}", model]).stdout.trim()}:9000`;
    const options = { store, home, repo, image, credential, upstream, adapter: claudeCode, model: "claude-haiku-5-5", timeoutMs: 60_000 };
    const result = await runTask({ ...options, budgetUsd: 1 });
    const { attempts, run } = store.details(result.runId);
    assert.deepEqual([result.state, result.reason], ["ready", "verified"], readFileSync(join(result.dir, `${result.runId}.1.stderr.txt`), "utf8"));
    assert.ok(attempts[0].cost_usd > 0);
    assert.equal(run.sandbox, image);
    const env = git(repo, "show", `${result.branch}:src/env.txt`);
    assert.doesNotMatch(env, new RegExp(SECRET));
    const seen = docker(["logs", model]).stdout.trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(seen.length >= 2 && seen.every((s) => s.auth === `Bearer ${SECRET}` && !s.key), "the gateway added the credential");
    const poor = await runTask({ ...options, budgetUsd: 0.0001 });
    assert.deepEqual([poor.state, poor.reason], ["stopped", "budget"]);
  } finally {
    docker(["rm", "-f", model]);
  }
});

after(() => { if (!problem) assert.equal(created(LABEL), "", "containers or networks were left behind"); });
