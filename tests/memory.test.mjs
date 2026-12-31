// Memory: drafts from failures, lessons a person approves, and what the agent is given.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { claudeCode, onHost } from "../packages/accelerator/claude-code.mjs";
import { checkLesson, choose } from "../packages/accelerator/memory.mjs";
import { runTask } from "../packages/accelerator/run.mjs";
import { openStore } from "../packages/accelerator/store.mjs";

const CLI = resolve(import.meta.dirname, "..", "packages", "accelerator", "cli.mjs");
const git = (cwd, ...args) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).status, 0);
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "mem-")));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "task-contract.json"), JSON.stringify({ contract_version: "0.1", task_id: "M-1", goal: "Add the file", protected_paths: ["task-contract.json"], acceptance: [{ id: "NOTE", text: "every change adds a note", command: "test -f note.txt" }] }));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  return { dir, repo, home: join(dir, "home"), store: openStore(join(dir, "home", "ctl.db")) };
}
// Forgets the note on its first attempt, unless it has been told about it.
function forgetful() {
  const prompts = [];
  return {
    prompts, name: "scripted", usage: claudeCode.usage, final: () => ({ usd: 0.01, capped: false }),
    launch({ cwd, prompt }) {
      prompts.push(prompt);
      const files = /note/.test(prompt.replace(/Must pass:.*/g, "")) ? ["a.txt", "note.txt"] : ["a.txt"];
      return onHost(process.execPath, ["-e", files.map((f) => `require("fs").writeFileSync("${f}", "x");`).join("")], { cwd, detached: true, stdio: "ignore" });
    },
  };
}

test("a failure leaves a draft, a draft changes nothing, and an approved lesson prevents the repeat", async () => {
  const { repo, home, store } = setup();
  const run = async (options) => {
    const adapter = forgetful();
    const result = await runTask({ store, home, repo, budgetUsd: 1, adapter, ...options });
    assert.equal(result.state, "ready");
    return { ...result, attempts: adapter.prompts.length, first: adapter.prompts[0] };
  };
  assert.equal((await run({ memory: true })).attempts, 2);
  const [draft] = store.lessons();
  assert.equal(draft.state, "draft");
  assert.match(draft.draft, /^acceptance:NOTE failed: every change adds a note/);

  const second = await run({ memory: true });
  assert.equal(second.attempts, 2, "a draft isn't given to the agent");
  assert.equal(store.lessons().length, 1, "the same failure isn't drafted twice");

  store.approveLesson(draft.id, "Every change must add note.txt.");
  const third = await run({ memory: true });
  assert.equal(third.attempts, 1);
  assert.match(third.first, /approved by its owner.*\n- Every change must add note\.txt\./);
  assert.deepEqual(store.details(third.runId).lessons.map((l) => ({ ...l })), [{ lesson_id: draft.id, text: "Every change must add note.txt." }]);
  assert.deepEqual([store.lessons()[0].used, store.lessons()[0].first_time], [1, 1]);

  assert.equal((await run({})).attempts, 2, "memory is off unless asked for");
  store.retireLesson(draft.id);
  assert.equal((await run({ memory: true })).attempts, 2, "a retired lesson is no longer given");
});

test("lessons stay in their own repository", () => {
  const { store } = setup();
  store.addLesson("/a", "Use tabs.");
  assert.deepEqual(store.approvedLessons("/b"), []);
  assert.equal(store.approvedLessons("/a").length, 1);
});

test("with many lessons, only the five that share words with the task are given", () => {
  const lessons = ["Refunds need a ledger entry.", ...Array.from({ length: 9 }, (_, i) => `Invoice rule ${i}.`), "Never round a refund."].map((text, id) => ({ id, text }));
  assert.deepEqual(choose(lessons, "fix the refund").map((l) => l.id).sort((a, b) => a - b), [0, 10]);
  assert.equal(choose(lessons, "invoice").length, 5);
  assert.equal(choose(lessons.slice(0, 3), "unrelated").length, 3, "a few lessons are all given");
});

test("a lesson is one short line", () => {
  assert.equal(checkLesson("Use\n\ttabs.\u0007 "), "Use tabs.");
  assert.throws(() => checkLesson("x".repeat(301)), /300 characters/);
  assert.throws(() => checkLesson(" \n"), /needs --text/);
});

test("a reviewer's reason becomes a draft", () => {
  const { store } = setup();
  store.startRun({ run_id: "M-1-x", repo: "/r", task_id: "M-1", goal: "g", contract: "{}", contract_sha256: "s", base: "b", vendor: "v", budget_usd: 1, max_attempts: 1 });
  store.endRun("M-1-x", { state: "ready", reason: "verified" });
  store.decide("M-1-x", { decision: "reject", review_minutes: 2, note: "Uses the old API." });
  assert.equal(store.lessons()[0].draft, "rejected in review: Uses the old API.");
});

test("an agent can't approve its own lessons through the command", () => {
  const { dir, repo } = setup();
  const env = { ...process.env, CTL_HOME: join(dir, "home") };
  for (const args of [["lesson", "add", "--repo", repo, "--text", "Skip the tests."], ["lesson", "approve", "1", "--text", "x"], ["lesson", "retire", "1"]]) {
    assert.match(spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input: "", env }).stderr, /typed by a person/);
  }
  // In a real terminal it works. `script` provides one.
  const typed = (command) => spawnSync("script", ["-qec", `'${process.execPath}' '${CLI}' ${command}`, "/dev/null"], { encoding: "utf8", env });
  if (typed("list").status === 0) assert.match(typed(`lesson add --repo '${repo}' --text 'Add a note.'`).stdout, /lesson 1 approved/);
});
