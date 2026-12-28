#!/usr/bin/env node
// Runs a task's hidden holdout test against one commit. The holdout lives outside the
// agent's workspace and is not part of ctl-verify: it is the check CTL didn't design.
//
//   node tools/run-holdout.mjs --repo <path> --head <rev> --holdout holdout/<task> [--out result.json]
//
// Exit codes: 0 PASS, 2 FAIL, 1 usage or runtime error.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function runHoldout({ repo, head, holdout }) {
  const dir = mkdtempSync(join(tmpdir(), "ctl-holdout-"));
  try {
    const [target, tests, home] = ["target", "tests", "home"].map((name) => join(dir, name));
    for (const path of [target, home]) mkdirSync(path);
    const commit = spawnSync("git", ["rev-parse", "--verify", `${head}^{commit}`], { cwd: repo, encoding: "utf8" });
    if (commit.status !== 0) throw new Error(`cannot resolve ${head}: ${commit.stderr}`);
    const archive = spawnSync("git", ["archive", commit.stdout.trim()], { cwd: repo, maxBuffer: 1 << 28 });
    const untar = spawnSync("tar", ["-x", "-C", target], { input: archive.stdout });
    if (archive.status !== 0 || untar.status !== 0) throw new Error("could not export the commit");
    cpSync(resolve(holdout), tests, { recursive: true });

    const files = readdirSync(tests).filter((f) => f.endsWith(".test.mjs")).map((f) => join(tests, f));
    const expected = files.reduce((n, f) => n + (readFileSync(f, "utf8").match(/^test\(/gm)?.length ?? 0), 0);
    if (!expected) throw new Error(`no holdout tests in ${holdout}`);
    const started = Date.now();
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], {
      cwd: tests,
      encoding: "utf8",
      timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: dir, HOLDOUT_TARGET: target },
    });
    // An exit code alone isn't enough: a run that stops early can still exit 0.
    const passed = Number(run.stdout.match(/^# pass (\d+)$/m)?.[1] ?? 0);
    return {
      head: commit.stdout.trim(),
      status: run.status === 0 && passed === expected ? "PASS" : "FAIL",
      passed,
      expected,
      failures: [...run.stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]),
      duration_ms: Date.now() - started,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  try {
    if (!args.repo || !args.head || !args.holdout) throw new Error("--repo, --head and --holdout are required");
    const result = runHoldout(args);
    const json = `${JSON.stringify(result, null, 2)}\n`;
    if (args.out) writeFileSync(args.out, json);
    else process.stdout.write(json);
    process.exitCode = result.status === "PASS" ? 0 : 2;
  } catch (error) {
    process.stderr.write(`run-holdout: ${error.message}\n`);
    process.exitCode = 1;
  }
}
