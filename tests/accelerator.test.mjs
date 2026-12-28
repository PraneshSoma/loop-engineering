// The accelerator against a scripted agent: no live runs. The agent is a real child process that
// edits files and posts usage telemetry the way Claude Code does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { claudeCode, onHost } from "../packages/accelerator/claude-code.mjs";
import { runTask } from "../packages/accelerator/run.mjs";
import { openStore, report } from "../packages/accelerator/store.mjs";

const CLI = resolve(import.meta.dirname, "..", "packages", "accelerator", "cli.mjs");
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

function project() {
  const dir = mkdtempSync(join(tmpdir(), "accel-"));
  const repo = join(dir, "repo");
  const files = {
    "package.json": JSON.stringify({ type: "module", scripts: { test: 'node --test "test/*.test.js"' } }),
    "src/add.js": "export const add = () => 0;\n",
    "test/add.test.js": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n',
    "task-contract.json": JSON.stringify({ contract_version: "0.1", task_id: "ADD-1", goal: "Make add work", scope: { paths: ["src/**"] }, protected_paths: ["test/**", "task-contract.json"], acceptance: [{ id: "A1", text: "tests pass", command: "npm test --silent" }] }),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return { repo, home: join(dir, "home"), store: openStore(join(dir, "home", "ctl.db")) };
}

// steps[n - 1] is the script for attempt n. spend(usd) reports a model call.
const PRELUDE = `import { writeFileSync } from "node:fs";
const spend = (usd) => fetch(process.env.ENDPOINT + "/v1/logs", { method: "POST", body: JSON.stringify({ event: "api_request", attributes: { "ctl.attempt_id": process.env.ATTEMPT, "ctl.task_id": "ADD-1", input_tokens: 10, output_tokens: 5, cost_usd: usd } }) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const good = () => writeFileSync("src/add.js", "export const add = (a, b) => a + b;\\n");
const bad = (n) => writeFileSync("src/add.js", "export const add = () => " + n + ";\\n");
`;
function agent(...steps) {
  const prompts = [];
  return {
    prompts,
    name: "scripted",
    launch({ cwd, prompt, attemptId, port }) {
      prompts.push(prompt);
      return onHost(process.execPath, ["--input-type=module", "-e", PRELUDE + steps[prompts.length - 1]], { cwd, detached: true, stdio: "ignore", env: { PATH: process.env.PATH, ENDPOINT: `http://127.0.0.1:${port}`, ATTEMPT: attemptId } });
    },
    usage: claudeCode.usage,
    final: () => ({ usd: null, capped: false }),
  };
}

test("a good change is verified, delivered as a branch and recorded", async () => {
  const { repo, home, store } = project();
  const result = await runTask({ store, home, repo, budgetUsd: 1, adapter: agent("await spend(0.02); good();") });
  assert.equal(result.state, "ready");
  assert.match(git(repo, "show", `${result.branch}:src/add.js`), /a \+ b/);
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.match(readFileSync(join(repo, "src/add.js"), "utf8"), /=> 0/, "the working copy is untouched");
  const { attempts, evidence, run } = store.details(result.runId);
  assert.deepEqual([attempts.length, attempts[0].cost_usd, attempts[0].output, attempts[0].verdict], [1, 0.02, 5, "VERIFIED"]);
  assert.deepEqual(evidence.map((e) => e.kind).sort(), ["diff", "verdict"]);
  assert.equal(run.head, git(repo, "rev-parse", result.branch));
});

test("a rejected change is retried with the reason, and both attempts are paid for", async () => {
  const { repo, home, store } = project();
  const adapter = agent("await spend(0.02); bad(1);", "await spend(0.03); good();");
  const result = await runTask({ store, home, repo, budgetUsd: 1, adapter });
  assert.equal(result.state, "ready");
  assert.match(adapter.prompts[1], /independent check rejected it:\n- acceptance:A1/);
  assert.equal(store.runs()[0].cost_usd, 0.05);
});

test("a run is killed when it reaches the budget, and nothing is delivered", async () => {
  const { repo, home, store } = project();
  const started = Date.now();
  const result = await runTask({ store, home, repo, budgetUsd: 0.05, adapter: agent("await spend(0.03); await spend(0.03); await sleep(60000); good();") });
  assert.deepEqual([result.state, result.reason], ["stopped", "budget"]);
  assert.ok(Date.now() - started < 10_000);
  assert.equal(git(repo, "branch", "--list", "ctl/*"), "");
});

test("the budget covers the whole run, not each attempt", async () => {
  const { repo, home, store } = project();
  const adapter = agent("await spend(0.04); bad(1);", "await spend(0.04); await sleep(60000);", "good();");
  const result = await runTask({ store, home, repo, budgetUsd: 0.06, adapter });
  assert.deepEqual([result.reason, adapter.prompts.length], ["budget", 2]);
});

test("a run stops at its attempts, its time limit, or when a retry changes nothing", async () => {
  const cases = [
    [["await spend(0.01); bad(1);", "await spend(0.01); bad(2);"], { maxAttempts: 2 }, "attempts"],
    [["await spend(0.01); await sleep(60000);"], { timeoutMs: 500 }, "timeout"],
    [["await spend(0.01); bad(1);", "await spend(0.01);"], {}, "no_progress"],
    [["await spend(0.01);"], {}, "no_change"],
    [["await spend(0.01); process.exit(3);"], {}, "agent_error"],
  ];
  for (const [steps, options, reason] of cases) {
    const { repo, home, store } = project();
    assert.equal((await runTask({ store, home, repo, budgetUsd: 1, adapter: agent(...steps), ...options })).reason, reason);
  }
});

test("a run whose cost can't be measured stops, even if the change looks good", async () => {
  const { repo, home, store } = project();
  const result = await runTask({ store, home, repo, budgetUsd: 1, adapter: agent("good();") });
  assert.deepEqual([result.state, result.reason], ["stopped", "cost_unknown"]);
});

test("editing the tests is refused, and commands planted in the agent's .git never run", async () => {
  const { repo, home, store } = project();
  const cheat = `await spend(0.01); writeFileSync("test/add.test.js", "");`;
  const refused = await runTask({ store, home, repo, budgetUsd: 1, maxAttempts: 1, adapter: agent(cheat) });
  assert.equal(refused.state, "stopped");
  assert.equal(store.details(refused.runId).attempts[0].verdict, "REJECT");
  const marker = join(home, "hook-ran");
  const hooked = `await spend(0.01); for (const h of ["reference-transaction", "pre-commit"]) writeFileSync(".git/hooks/" + h, "#!/bin/sh\\ntouch ${marker}\\n", { mode: 0o755 }); writeFileSync(".git/config", "[core]\\nfsmonitor = touch ${marker}\\n[filter \\"x\\"]\\nclean = touch ${marker}; cat\\n"); writeFileSync(".git/info/attributes", "* filter=x\\n"); good();`;
  assert.equal((await runTask({ store, home, repo, budgetUsd: 1, adapter: agent(hooked) })).state, "ready");
  assert.equal(existsSync(marker), false);
});

test("a run that died is marked interrupted the next time the record is opened", () => {
  const { home, store } = project();
  store.startRun({ run_id: "ADD-1-x", repo: "/r", task_id: "ADD-1", goal: "g", contract: "{}", contract_sha256: "s", base: "b", vendor: "v", budget_usd: 1, max_attempts: 1 });
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const script = `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(process.argv[1]).prepare("UPDATE runs SET pid = ?").run(${dead});`;
  assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", script, join(home, "ctl.db")]).status, 0);
  assert.deepEqual(openStore(join(home, "ctl.db")).runs().map((r) => [r.state, r.reason]), [["stopped", "interrupted"]]);
});

test("cost per accepted change counts the failures, and review time when there's a rate", async () => {
  const { repo, home, store } = project();
  const first = await runTask({ store, home, repo, budgetUsd: 1, adapter: agent("await spend(0.10); good();") });
  await runTask({ store, home, repo, budgetUsd: 1, maxAttempts: 1, adapter: agent("await spend(0.30); bad(1);") });
  assert.equal(report(store.runs()).cost_per_accepted_change, null, "verified isn't accepted");
  store.decide(first.runId, { decision: "accept", review_minutes: 6 });
  assert.equal(report(store.runs()).cost_per_accepted_change.toFixed(2), "0.40");
  assert.equal(report(store.runs(), 100).cost_per_accepted_change.toFixed(2), "10.40");
  assert.throws(() => store.decide(first.runId, { decision: "reject", review_minutes: 1 }), /is accepted/);
});

test("the command never falls back to no sandbox, and refuses a decision that isn't typed", () => {
  const { repo, home } = project();
  const ctl = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input: "", env: { ...process.env, CTL_HOME: home } });
  const noDocker = spawnSync(process.execPath, [CLI, "run", "--repo", repo, "--budget-usd", "1"], { encoding: "utf8", env: { PATH: "/nonexistent", CTL_HOME: home } });
  assert.equal(noDocker.status, 1);
  assert.match(noDocker.stderr, /Docker isn't running.*add --trusted/);
  assert.match(ctl("decide", "x", "accept", "--minutes", "1").stderr, /typed by a person/);
  assert.match(ctl("report").stdout, /none accepted yet/);
});
