#!/usr/bin/env node
// Three real bugs from the yaml library (github.com/eemeli/yaml), to try ctl on.
//
//   node tools/yaml-tasks.mjs setup <new folder>   makes the project, with branches task-1 to task-3
//   node tools/yaml-tasks.mjs results <folder>     scores every finished run
//
// The maintainers' own tests for each fix are never put in the project. They're only used to score.
// See docs/real-project-tasks.md.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensureImage } from "../packages/accelerator/sandbox/sandbox.mjs";
import { openStore } from "../packages/accelerator/store.mjs";
import { verify } from "../packages/ctl-verify/cli.mjs";

const UPSTREAM = process.env.YAML_UPSTREAM ?? "https://github.com/eemeli/yaml.git";
const BASE = "77f3df5ec000c602e07efb679271c30811806943";
const TASKS = [
  { n: 1, fix: "dc72566d281282bb10113f62e99b0a0fe9a47dc5", tests: "tests/doc/errors.ts", goal: "Report a character code that is too high, instead of crashing" },
  { n: 2, fix: "55e2079173b7389ef24e97592890c40f602078ad", tests: "tests/doc/parse.ts", goal: "Parse a list used as a key after a blank line or a comment" },
  { n: 3, fix: "bf03c0cb1ee997c56ed85c70f56c73e05b1cc001", tests: "tests/doc/types.ts", goal: "Write back a number that is too big exactly as it was read" },
];
const SHARED = { contract_version: "0.1", scope: { paths: ["src/**"] }, protected_paths: ["tests/**", "TASK.md", "task-contract.json", "package.json", "package-lock.json", "*.config.js", "tsconfig.json"] };
const home = process.env.CTL_HOME ?? join(homedir(), ".ctl");

const git = (cwd, args, input) => {
  const r = spawnSync("git", ["-c", "user.name=ctl", "-c", "user.email=ctl@example.invalid", ...args], { cwd, input, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout;
};

// Only the commits needed, kept apart from the project so the fixes aren't in its history.
function upstream() {
  const dir = join(home, "yaml-upstream.git");
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q", "--bare"]);
  }
  const missing = [BASE, ...TASKS.map((t) => t.fix)].filter((sha) => spawnSync("git", ["cat-file", "-e", `${sha}^{tree}`], { cwd: dir }).status !== 0);
  if (missing.length) git(dir, ["fetch", "-q", "--depth", "2", UPSTREAM, ...missing]);
  return dir;
}

function setup(folder) {
  if (existsSync(folder)) throw new Error("give the path of a folder that doesn't exist yet");
  const source = upstream();
  mkdirSync(folder, { recursive: true });
  const archive = spawnSync("git", ["archive", BASE], { cwd: source, maxBuffer: 1 << 28 });
  if (archive.status !== 0 || spawnSync("tar", ["-x"], { cwd: folder, input: archive.stdout }).status !== 0) throw new Error("couldn't unpack the project");
  // These two need large test collections that live in other repositories.
  for (const file of ["json-test-suite.ts", "yaml-test-suite.ts"]) rmSync(join(folder, "tests", file));
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["add", "-A"]);
  git(folder, ["commit", "-qm", `yaml at ${BASE.slice(0, 7)}, from github.com/eemeli/yaml`]);
  for (const { n, goal } of TASKS) {
    git(folder, ["checkout", "-q", "-b", `task-${n}`, "main"]);
    copyFileSync(join(import.meta.dirname, "yaml-tasks", `${n}.md`), join(folder, "TASK.md"));
    copyFileSync(join(import.meta.dirname, "yaml-tasks", `${n}.ts`), join(folder, "tests", "task.ts"));
    writeFileSync(join(folder, "task-contract.json"), `${JSON.stringify({
      ...SHARED, task_id: `YAML-${n}`, goal,
      acceptance: [{ id: "REPORTED", text: "the reported problem is fixed", command: "npx vitest run tests/task.ts" }, { id: "EXISTING", text: "everything else still works", command: "npx vitest run --exclude tests/task.ts" }],
    }, null, 2)}\n`);
    git(folder, ["add", "-A"]);
    git(folder, ["commit", "-qm", `Task ${n}: ${goal}`]);
  }
  git(folder, ["checkout", "-q", "task-1"]);
  console.log(`Ready: ${resolve(folder)}, on branch task-1`);
}

// Does a change pass the tests the maintainers wrote for their own fix?
export function passesMaintainersTests({ folder, head, task, image }) {
  const scratch = mkdtempSync(join(tmpdir(), "yaml-score-"));
  try {
    const source = upstream();
    git(scratch, ["clone", "-q", "--no-checkout", folder, "repo"]);
    const repo = join(scratch, "repo");
    git(repo, ["fetch", "-q", "origin", head]);
    const commitWith = (rev) => {
      git(repo, ["checkout", "-q", "--detach", "-f", rev]);
      git(repo, ["checkout", "-q", `origin/task-${task.n}`, "--", "tests"]);
      git(repo, ["apply"], git(source, ["diff", `${task.fix}^`, task.fix, "--", "tests"]));
      writeFileSync(join(repo, "task-contract.json"), JSON.stringify({ ...SHARED, task_id: `YAML-${task.n}`, goal: task.goal, acceptance: [{ id: "HIDDEN", text: "the maintainers' tests pass", command: `npx vitest run ${task.tests}` }] }));
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "score"]);
      return git(repo, ["rev-parse", "HEAD"]).trim();
    };
    const base = commitWith(`origin/task-${task.n}`);
    const verdict = verify({ repo, base, head: commitWith(head), image, cache: join(home, "packages") });
    return verdict.checks.find((c) => c.name === "acceptance:HIDDEN")?.status ?? verdict.overall;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function results(folder) {
  const top = git(folder, ["rev-parse", "--show-toplevel"]).trim();
  const store = openStore(join(home, "ctl.db"));
  const runs = store.runs().filter((r) => r.repo === top && r.state !== "running");
  store.close();
  if (!runs.length) return console.log("No finished runs for this folder yet.");
  const image = ensureImage(console.log);
  const word = { PASS: "pass", FAIL: "fail" };
  const rows = runs.map((r) => {
    const task = TASKS.find((t) => r.task_id === `YAML-${t.n}`);
    return {
      task: task?.n ?? r.task_id, help: [r.search && `search (${r.search})`, r.memory && "memory"].filter(Boolean).join(" + ") || "none",
      checks: r.head ? "pass" : `stopped: ${r.reason}`, "maintainers' tests": r.head && task ? (word[passesMaintainersTests({ folder: top, head: r.head, task, image })] ?? "unclear") : "not run",
      attempts: r.attempts, usd: r.unknown_costs ? "unknown" : (r.cost_usd ?? 0).toFixed(4), seconds: Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 1000),
      review: ["accepted", "rejected"].includes(r.state) ? `${r.state}, ${r.review_minutes} min` : "waiting",
    };
  }).sort((a, b) => (a.task > b.task ? 1 : a.task < b.task ? -1 : 0));
  const columns = Object.keys(rows[0]);
  console.log([columns, columns.map(() => "---"), ...rows.map((r) => columns.map((c) => r[c]))].map((r) => `| ${r.join(" | ")} |`).join("\n"));
  console.log("\nThree tasks are examples, not proof. One difference between two runs can be luck.");
}

const [command, folder] = process.argv.slice(2);
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    if (!folder || !["setup", "results"].includes(command)) throw new Error("use: setup <new folder>, or results <folder>");
    if (command === "setup") setup(folder);
    else results(folder);
  } catch (error) {
    console.error(`yaml-tasks: ${error.message}`);
    process.exitCode = 1;
  }
}
