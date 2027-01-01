#!/usr/bin/env node
// Does a lesson from a review change what the agent does next time? Live, billed runs.
//
//   node tools/bench/memory-eval.mjs --out rows.csv --model <id> [--runs 4]
//
// The lesson is a reviewer's preference that no test or task file mentions. A run follows it if an
// added line contains a comment starting "Why:". Runs our own practice tasks, without the sandbox.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { claudeCode } from "../../packages/accelerator/claude-code.mjs";
import { runTask } from "../../packages/accelerator/run.mjs";
import { openStore } from "../../packages/accelerator/store.mjs";
import { copyFixture } from "./fixture.mjs";

const LESSON = 'Explain each fix in a code comment that starts with "Why:". Changes without one were rejected in review.';
const TASKS = ["s2-discount", "s4-sku"];
const { values } = parseArgs({ options: { out: { type: "string" }, model: { type: "string" }, runs: { type: "string", default: "4" } } });
if (!values.out || !values.model) throw new Error("--out and --model are required");
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

async function one({ task, memory, n }) {
  const root = mkdtempSync(join(tmpdir(), "memory-eval-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  copyFixture(task, repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  const store = openStore(join(home, "ctl.db"));
  store.addLesson(git(repo, "rev-parse", "--show-toplevel"), LESSON); // stored in both arms, used in one
  const r = await runTask({ store, home, repo, budgetUsd: 0.05, timeoutMs: 240_000, model: values.model, adapter: claudeCode, memory });
  const { attempts } = store.details(r.runId);
  // Judged on the first attempt, whether or not it was verified.
  const diff = attempts[0].verdict ? readFileSync(join(r.dir, `${r.runId}.1.diff`), "utf8") : "";
  return { task, memory: memory ? "on" : "off", n, first_verdict: attempts[0].verdict ?? r.reason, followed: Number(/^\+.*(\/\/|\*)\s*Why:/m.test(diff)), attempts: attempts.length, usd: r.spent.toFixed(6) };
}

const jobs = TASKS.flatMap((task) => Array.from({ length: Number(values.runs) }, (_, n) => [true, false].map((memory) => ({ task, memory, n: n + 1 }))).flat());
const rows = [];
// Listeners for interrupts are added per run, and several run at once.
process.setMaxListeners(50);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) rows.push(await one(job));
}));
rows.sort((a, b) => a.task.localeCompare(b.task) || a.memory.localeCompare(b.memory) || a.n - b.n);
const columns = Object.keys(rows[0]);
writeFileSync(values.out, `${[columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.join(",")).join("\n")}\n`);
for (const arm of ["off", "on"]) {
  const mine = rows.filter((r) => r.memory === arm);
  const sum = (f) => mine.reduce((t, r) => t + f(r), 0);
  console.log(`memory ${arm}: followed ${sum((r) => r.followed)}/${mine.length}, verified first time ${sum((r) => Number(r.first_verdict === "VERIFIED"))}/${mine.length}, mean $${(sum((r) => Number(r.usd)) / mine.length).toFixed(4)}`);
}
