// One task, start to finish: a fresh copy of the repository, an agent under a budget, an
// independent verdict, a bounded number of retries, and a record of all of it.
//
// The original repository is only ever given a new branch, and only once the change is VERIFIED.
// Merging it is a person's decision.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startReceiver } from "../../tools/telemetry/receive.mjs";
import { validateTaskContract } from "../../tools/lib/task-contract.mjs";
import { verify } from "../ctl-verify/cli.mjs";
import { show } from "../ctl-verify/git.mjs";
import { installDependencies } from "../ctl-verify/dependencies.mjs";
import { findPieces, render } from "../knowledge/context.mjs";
import { choose, draftsFrom, renderLessons } from "./memory.mjs";
import { openSandbox } from "./sandbox/sandbox.mjs";

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=ctl", "-c", "user.email=ctl@example.invalid", ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim()}`);
  return r.stdout.trim();
};
const GRACE_MS = 5000;

function prompt(contract, hasTaskFile, sandboxed, context, feedback) {
  return [
    hasTaskFile ? "Do the task described in TASK.md." : contract.goal,
    contract.scope?.paths?.length ? `Change only files matching: ${contract.scope.paths.join(", ")}` : "",
    contract.protected_paths.length ? `Never change files matching: ${contract.protected_paths.join(", ")}` : "",
    ...(contract.acceptance ?? []).filter((a) => a.command).map((a) => `Must pass: ${a.command}`),
    sandboxed ? "There is no internet access. The project's packages are already in node_modules, which is read-only." : "",
    context ? `\n${context}` : "",
    feedback ? `\nAn earlier attempt is already in this folder. An independent check rejected it:\n${feedback}\nFix that.` : "",
  ].filter(Boolean).join("\n");
}

// A git repository inside the change could bring its own settings, and git would run them here.
// Links aren't followed.
const hasNestedRepository = (dir, top = true) => readdirSync(dir, { withFileTypes: true }).some((entry) => (
  entry.name.toLowerCase() === ".git" ? !top : entry.isDirectory() && hasNestedRepository(join(dir, entry.name), false)));

// Runs one attempt and stops it at the budget or the time limit. The vendor's own cap is the first
// line of defence; this watchdog reads the telemetry, so it doesn't rely on that cap working.
function supervise({ adapter, launch, usageFile, spentBefore, budgetUsd, timeoutMs, onChild }) {
  return new Promise((done, fail) => {
    const { child, stop: signalAgent } = adapter.launch(launch);
    onChild(signalAgent);
    let stopped;
    let highest = 0;
    const live = () => {
      if (!existsSync(usageFile)) return null;
      // The last line can still be being written.
      const lines = readFileSync(usageFile, "utf8").split("\n").slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
      const usage = adapter.usage(lines, launch.taskId, launch.attemptId);
      // Code the agent runs can send telemetry too. A total that falls, or isn't a number, was tampered with.
      const usd = usage.usd?.amount ?? 0;
      if (!(usd >= highest)) throw new Error("telemetry can't be trusted");
      highest = usd;
      return usage;
    };
    const kill = (signal) => {
      try {
        signalAgent(signal);
      } catch {
        // already gone
      }
    };
    const stop = (reason) => {
      if (stopped) return;
      stopped = reason;
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), GRACE_MS).unref();
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const watch = setInterval(() => {
      try {
        if (spentBefore + (live()?.usd?.amount ?? 0) >= budgetUsd) stop("budget");
      } catch {
        stop("cost_unknown");
      }
    }, 250);
    child.on("error", (error) => {
      clearTimeout(timer);
      clearInterval(watch);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearInterval(watch);
      kill("SIGKILL"); // anything the agent left running
      let usage;
      try {
        usage = live();
      } catch {
        stopped ??= "cost_unknown";
      }
      const final = adapter.final(launch.dir, launch.attemptId);
      const known = [usage?.usd?.amount, final.usd].filter((n) => typeof n === "number");
      done({ code, stopped: stopped ?? (final.capped ? "budget" : undefined), usd: known.length ? Math.max(...known) : null, tokens: usage?.tokens });
    });
  });
}

export async function runTask({ store, home, repo, contractPath = "task-contract.json", budgetUsd, maxAttempts = 3, timeoutMs = 15 * 60_000, model, adapter, image, credential, upstream, registry, search, memory = false, log = () => {} }) {
  if (!(budgetUsd > 0)) throw new Error("a budget above zero is required");
  if (!(Number.isInteger(maxAttempts) && maxAttempts > 0)) throw new Error("attempts must be a whole number above zero");
  const source = git(resolve(repo), "rev-parse", "--show-toplevel");
  if (git(source, "status", "--porcelain", "--untracked-files=no")) throw new Error("the repository has uncommitted changes. Commit or stash them first.");
  const base = git(source, "rev-parse", "HEAD");
  const contractText = show(source, base, contractPath);
  if (contractText === undefined) throw new Error(`${contractPath} isn't committed`);
  const contract = JSON.parse(contractText);
  const errors = validateTaskContract(contract);
  if (errors.length) throw new Error(`invalid contract: ${errors.join("; ")}`);
  if (!contract.acceptance?.some((a) => a.command)) throw new Error("the contract has no acceptance command, so nothing could be verified");

  const cache = join(home, "packages");
  const packages = image ? installDependencies({ repo: source, base, rev: base, image, cache, registry, log }) : [];

  // What the task says, looked up in the repository as it is before the change.
  const task = show(source, base, "TASK.md") ?? contract.goal;
  const lessons = memory ? choose(store.approvedLessons(source), task) : [];
  const pieces = search ? await findPieces({
    repo: source, rev: base, query: task, mode: search, home, exclude: ["TASK.md", contractPath], log,
  }) : [];
  const context = [renderLessons(lessons), render(pieces)].filter(Boolean).join("\n\n");

  const runId = `${contract.task_id}-${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(2, 17)}`;
  const dir = join(home, "runs", runId);
  const work = join(dir, "repo");
  // The agent controls everything in its copy, including .git, where a hook or a setting can run
  // commands. So changes are read into, and verified from, a second copy the agent isn't given.
  const ledger = join(dir, "ledger");
  mkdirSync(dir, { recursive: true });
  git(dir, "clone", "-q", "--no-hardlinks", source, work);
  git(work, "remote", "remove", "origin"); // the agent has nowhere to push
  git(work, "checkout", "-q", "-B", "ctl-work", base);
  git(dir, "clone", "-q", "--no-hardlinks", "--no-checkout", source, ledger);
  const snapshot = (...args) => git(dir, `--git-dir=${join(ledger, ".git")}`, `--work-tree=${work}`, ...args);
  snapshot("read-tree", base);

  store.startRun({
    memory: memory ? "on" : null, search, sandbox: image, run_id: runId, repo: source, task_id: contract.task_id, goal: contract.goal, contract: contractText,
    contract_sha256: createHash("sha256").update(contractText).digest("hex"), base, vendor: adapter.name, model, budget_usd: budgetUsd, max_attempts: maxAttempts,
  });
  if (context) {
    if (lessons.length) log(`giving the agent ${lessons.length} lesson(s) from earlier runs`);
    if (pieces.length) log(`giving the agent ${pieces.length} pieces from: ${[...new Set(pieces.map((p) => p.path))].join(", ")}`);
    store.useLessons(runId, lessons);
    writeFileSync(join(dir, "context.md"), `${context}\n`);
    store.evidence(runId, null, "context", join(dir, "context.md"));
  }
  let usageFile = join(dir, "usage.jsonl");
  let server;
  let sandbox;
  let signalAgent;
  const interrupt = () => {
    try {
      signalAgent?.("SIGKILL");
    } catch {
      // already gone
    }
    sandbox?.close();
    store.endRun(runId, { state: "stopped", reason: "interrupted" });
    process.exit(130);
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);

  let spent = 0;
  const end = (state, reason, rest = {}) => {
    store.endRun(runId, { state, reason, ...rest });
    return { runId, state, reason, spent, dir, ...rest };
  };
  try {
    if (image) {
      sandbox = openSandbox({ packages, runId, dir, work, credential, image, upstream, lifetimeMs: maxAttempts * (timeoutMs + 10 * 60_000) });
      usageFile = sandbox.usageFile;
    } else server = await startReceiver(usageFile, 0);
    const port = server?.address().port;
    let feedback;
    let lastTree = git(ledger, "rev-parse", `${base}^{tree}`);
    for (let n = 1; n <= maxAttempts; n += 1) {
      const attemptId = `${runId}.${n}`;
      store.startAttempt({ attempt_id: attemptId, run_id: runId, n });
      log(`attempt ${n} of ${maxAttempts}, $${(budgetUsd - spent).toFixed(4)} left`);
      const result = await supervise({
        adapter, usageFile, spentBefore: spent, budgetUsd, timeoutMs, onChild: (stop) => { signalAgent = stop; },
        launch: { cwd: work, prompt: prompt(contract, existsSync(join(work, "TASK.md")), Boolean(image), context, feedback), taskId: contract.task_id, attemptId, budgetUsd: Number((budgetUsd - spent).toFixed(6)), model, port, dir, sandbox },
      });
      signalAgent = undefined;
      spent += result.usd ?? 0;
      const row = { exit_code: result.code, cost_usd: result.usd, ...(result.tokens ? { uncached_input: result.tokens.uncached_input, cache_read: result.tokens.cache_read, cache_write: result.tokens.cache_write, output: result.tokens.output } : {}) };
      const close = (extra) => store.endAttempt(attemptId, { ...row, ...extra });
      for (const kind of ["transcript.jsonl", "stderr.txt"]) if (existsSync(join(dir, `${attemptId}.${kind}`))) store.evidence(runId, attemptId, kind.split(".")[0], join(dir, `${attemptId}.${kind}`));

      if (result.stopped) { close(); return end("stopped", result.stopped); }
      // Without a cost there's no budget to enforce, so don't carry on.
      // The gateway counts model calls itself. More of them than telemetry reported means some spending wasn't counted.
      if (result.usd === null || (sandbox && sandbox.calls() > adapter.calls(usageFile))) { close(); return end("stopped", "cost_unknown"); }
      if (result.code !== 0) { close(); return end("stopped", "agent_error"); }

      if (hasNestedRepository(work)) { close(); return end("stopped", "nested_repository"); }

      // One commit on top of base, whatever the agent did with git in between.
      snapshot("add", "-A");
      const tree = snapshot("write-tree");
      if (tree === lastTree) { close(); return end("stopped", n === 1 ? "no_change" : "no_progress"); }
      lastTree = tree;
      const head = git(ledger, "commit-tree", tree, "-p", base, "-m", `${contract.task_id}: ${contract.goal}`);
      git(ledger, "update-ref", `refs/ctl/${attemptId}`, head);
      const verdict = verify({ repo: ledger, base, head, contractPath, image, cache, registry });
      const failed = verdict.checks.filter((c) => c.status !== "PASS");
      const files = { verdict: `${attemptId}.verdict.json`, diff: `${attemptId}.diff` };
      writeFileSync(join(dir, files.verdict), `${JSON.stringify(verdict, null, 2)}\n`);
      writeFileSync(join(dir, files.diff), `${git(ledger, "diff", base, head)}\n`);
      for (const [kind, file] of Object.entries(files)) store.evidence(runId, attemptId, kind, join(dir, file));
      close({ verdict: verdict.overall, failed_checks: failed.map((c) => c.name).join(", ") || null });
      log(`attempt ${n}: ${verdict.overall}${failed.length ? ` (${failed.map((c) => c.name).join(", ")})` : ""}, $${result.usd.toFixed(4)}`);

      if (verdict.overall === "VERIFIED") {
        const branch = `ctl/${runId}`;
        git(source, "fetch", "-q", "--no-tags", ledger, `refs/ctl/${attemptId}:refs/heads/${branch}`);
        return end("ready", "verified", { branch, head });
      }
      store.draft(runId, source, draftsFrom(failed));
      if (spent >= budgetUsd) return end("stopped", "budget");
      feedback = failed.map((c) => `- ${c.name}: ${c.detail}`).join("\n");
    }
    return end("stopped", "attempts");
  } catch (error) {
    end("stopped", "internal_error");
    throw error;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    sandbox?.close();
    server?.closeAllConnections();
    server?.close();
  }
}
