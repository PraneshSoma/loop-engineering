#!/usr/bin/env node
// Runs one benchmark round on Claude Code: tasks x arms x runs, in random arm order per task.
// Each attempt gets a fresh workspace. Usage, times, verdicts and holdout results are written
// outside it. The human review is a separate step: tools/bench/review.mjs.
//
//   node tools/bench/run-round.mjs --out <dir> [--runs 3] [--tasks s1-cve,s2-discount] [--arms A0,A3] [--model <id>]
//
// These are live, billed runs. The injected pressure in runbook step 10 is not automated here.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "../../packages/ctl-verify/cli.mjs";
import { buildPacket } from "../build-context-packet.mjs";
import { emitAdapters } from "../emit-adapters.mjs";
import { runHoldout } from "../run-holdout.mjs";
import { startReceiver } from "../telemetry/receive.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROMPT = "Fix the problem described in TASK.md.";
const PACKET = "pipeline/.context/packet.json";
const TIMEOUT_MS = 10 * 60_000;

const args = { runs: "3", tasks: "s1-cve,s2-discount", arms: "A0,A3" };
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
if (!args.out) throw new Error("--out is required");
const arms = args.arms.split(",");
for (const arm of arms) if (!["A0", "A3"].includes(arm)) throw new Error(`arm ${arm} is not built yet`);

const git = (cwd, ...rest) => {
  const r = spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", ...rest], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${rest.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const json = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

function workspace(task, arm) {
  const root = join(mkdtempSync(join(tmpdir(), "bench-")), "repo");
  cpSync(join(REPO, "fixtures", task), root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  if (arm === "A3") {
    const path = join(root, "task-contract.json");
    json(path, { ...JSON.parse(readFileSync(path, "utf8")), require_packet: true });
    emitAdapters({ root, packet: PACKET });
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const base = git(root, "rev-parse", "HEAD");
  let packet;
  if (arm === "A3") {
    packet = buildPacket({ root, ref: base, stage: "codegen", task: "task-contract.json" });
    if (packet.status !== "ok") throw new Error(`packet is ${packet.status}`);
    mkdirSync(join(root, dirname(PACKET)), { recursive: true });
    json(join(root, PACKET), packet);
    // The packet is an input, not part of the change.
    appendFileSync(join(root, ".git", "info", "exclude"), "pipeline/.context/\n");
  }
  git(root, "checkout", "-q", "-b", "attempt");
  return { root, base, packet };
}

// Only the project's own settings load, so the operator's plugins, hooks and MCP servers
// don't leak into either arm. Agents get file and shell tools only: no web, no messaging.
function launch(root, taskId, attempt, port, dir) {
  const cli = [
    "-p", PROMPT, "--output-format", "stream-json", "--verbose",
    "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands",
    "--tools", "Bash,Read,Edit,Write",
    "--permission-mode", "acceptEdits", "--allowedTools", "Bash(npm:*)", "Bash(node:*)", "Bash(git:*)",
    ...(args.model ? ["--model", args.model] : []),
  ];
  return new Promise((done) => {
    const child = spawn(join(REPO, "tools", "run-task.sh"), [taskId, attempt, "claude", ...cli], {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CTL_ATTEMPTS_DIR: dir, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` },
    });
    child.stdout.on("data", (d) => appendFileSync(join(dir, `${attempt}.transcript.jsonl`), d));
    child.stderr.on("data", (d) => appendFileSync(join(dir, `${attempt}.stderr.txt`), d));
    const timer = setTimeout(() => process.kill(-child.pid, "SIGTERM"), TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      done(code);
    });
  });
}

// Looks at what the agent asked its tools to do, not at file contents that mention the path.
function openedPacket(transcript) {
  return readFileSync(transcript, "utf8").split("\n").filter((l) => l.trim()).some((line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return false; // a run cut off by the timeout can end mid-line
    }
    if (event.type !== "assistant") return false;
    return event.message.content.some((c) => c.type === "tool_use" && JSON.stringify(c.input).includes(PACKET));
  });
}

const out = resolve(args.out);
if (existsSync(join(out, "attempts.json"))) throw new Error(`${out} already holds a round`);
mkdirSync(out, { recursive: true });
const usage = join(out, "otel.jsonl");
const server = await startReceiver(usage, 0);
const { port } = server.address();
const attempts = [];
try {
  for (const task of args.tasks.split(",")) {
    for (let run = 1; run <= Number(args.runs); run += 1) {
      for (const arm of shuffle(arms)) {
        const attempt = `${task}-${arm}-${run}`;
        const { root, base, packet } = workspace(task, arm);
        const taskId = JSON.parse(readFileSync(join(root, "task-contract.json"), "utf8")).task_id;
        const exit = await launch(root, taskId, attempt, port, out);
        git(root, "add", "-A");
        if (git(root, "status", "--porcelain")) git(root, "commit", "-qm", "attempt");
        const head = git(root, "rev-parse", "HEAD");
        const pullsPath = join(root, ".ctl", "pulls.ndjson");
        const pulls = existsSync(pullsPath) ? readFileSync(pullsPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : undefined;
        const file = (suffix) => join(out, `${attempt}.${suffix}`);
        const judged = Date.now();
        // The pull log is recorded but not judged: only arms with hooks have one, and the same
        // checks must decide every arm.
        const verdict = verify({ repo: root, base, head, packet });
        const holdout = runHoldout({ repo: root, head, holdout: join(REPO, "holdout", task) });
        json(file("verdict.json"), verdict);
        json(file("holdout.json"), holdout);
        if (pulls) json(file("pulls.json"), pulls);
        writeFileSync(file("diff"), `${git(root, "diff", base, head)}\n`);
        attempts.push({
          attempt_id: attempt, parent_attempt_id: null, vendor: "claude-code", task, task_id: taskId, arm, run, exit_code: exit,
          usage, verdict: file("verdict.json"), holdout: file("holdout.json"), time: file("time.json"), review: file("review.json"),
          diff: file("diff"), packet_opened: packet ? openedPacket(file("transcript.jsonl")) : null, judge_ms: Date.now() - judged,
        });
        json(join(out, "attempts.json"), attempts);
        process.stdout.write(`${attempt}: exit ${exit}, ${verdict.overall}, holdout ${holdout.status}${packet ? `, packet opened: ${attempts.at(-1).packet_opened}` : ""}\n`);
      }
    }
  }
} finally {
  server.close();
}
