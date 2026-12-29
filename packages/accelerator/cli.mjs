#!/usr/bin/env node
// ctl: run a coding task under a budget, verify it independently, and keep the record.
//
//   ctl run --repo <path> --budget-usd <n> [--contract task-contract.json]
//           [--attempts 3] [--timeout-min 15] [--model <id>] [--trusted: no sandbox]
//           [--search keyword|meaning|both: give the agent the most relevant parts of the repo]
//   ctl search "<question>" --repo <path> [--search keyword|meaning|both]
//   ctl list
//   ctl show <run>
//   ctl decide <run> accept|reject --minutes <n> [--note "..."]
//   ctl report [--hourly-rate <n>]
//
// Everything is kept in ~/.ctl, or in $CTL_HOME.
// Exit codes for run: 0 ready for review, 2 stopped, 1 usage or internal error.
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { claudeCode } from "./claude-code.mjs";
import { runTask } from "./run.mjs";
import { credentialFrom, dockerProblem, ensureImage } from "./sandbox/sandbox.mjs";
import { findPieces } from "../knowledge/context.mjs";
import { openStore, report } from "./store.mjs";

const WHY = {
  budget: "it reached the budget", timeout: "it reached the time limit", attempts: "it used every attempt without passing",
  no_change: "the agent changed nothing", no_progress: "the agent's retry changed nothing", cost_unknown: "the cost couldn't be measured, so the budget couldn't be enforced",
  nested_repository: "the change contains another git repository",
  agent_error: "the agent exited with an error", interrupted: "it was interrupted", internal_error: "the accelerator itself failed",
};
const usd = (n) => (n === null || n === undefined ? "unknown" : `$${n.toFixed(4)}`);
const number = (value, name) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a number of zero or more`);
  return n;
};
const out = (text) => process.stdout.write(`${text}\n`);

async function main() {
  const { positionals: [command, id, decision], values } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries([...["repo", "budget-usd", "contract", "attempts", "timeout-min", "model", "minutes", "note", "hourly-rate", "search"].map((n) => [n, { type: "string" }]), ["trusted", { type: "boolean" }]]),
  });
  if (!["run", "search", "list", "show", "decide", "report"].includes(command)) throw new Error("use one of: run, search, list, show, decide, report");
  const home = process.env.CTL_HOME ?? join(homedir(), ".ctl");
  const store = openStore(join(home, "ctl.db"));
  try {
    if (command === "run") {
      if (!values.repo || !values["budget-usd"]) throw new Error("run needs --repo and --budget-usd");
      // Never falls back to running without the sandbox: that has to be asked for.
      const problem = values.trusted ? undefined : dockerProblem();
      if (problem) throw new Error(`${problem}. To run without the sandbox, with your own access to this machine, add --trusted. Do that only for code you trust.`);
      const sandbox = values.trusted ? {} : { credential: credentialFrom(process.env), image: ensureImage(out) };
      const result = await runTask({
        ...sandbox, store, home, repo: values.repo, contractPath: values.contract, budgetUsd: number(values["budget-usd"], "budget-usd"),
        maxAttempts: number(values.attempts, "attempts"), timeoutMs: values["timeout-min"] ? number(values["timeout-min"], "timeout-min") * 60_000 : undefined,
        search: values.search, model: values.model, adapter: claudeCode, log: out,
      });
      if (result.state === "ready") {
        out(`\nReady for review: ${result.runId}, ${usd(result.spent)}\n  git diff ${result.branch}~1 ${result.branch}\n  ctl decide ${result.runId} accept|reject --minutes <n>`);
      } else {
        out(`\nStopped: ${result.runId}, because ${WHY[result.reason]}. ${usd(result.spent)} spent.\n  Files: ${result.dir}`);
        process.exitCode = 2;
      }
    } else if (command === "search") {
      if (!id || !values.repo) throw new Error("search needs a question and --repo");
      for (const p of await findPieces({ repo: values.repo, rev: "HEAD", query: id, mode: values.search, home, log: out })) {
        out(`${p.path}:${p.start}-${p.end}  ${p.text.split("\n").find((l) => l.trim())?.trim().slice(0, 90)}`);
      }
    } else if (command === "list") {
      for (const r of store.runs()) out([r.run_id, r.state, r.state === "stopped" ? r.reason : "", `${r.attempts} attempt(s)`, usd(r.cost_usd)].filter(Boolean).join("  "));
    } else if (command === "show") {
      const details = store.details(id ?? "");
      if (!details.run) throw new Error(`no run called ${id}`);
      out(JSON.stringify(details, null, 2));
    } else if (command === "decide") {
      if (!["accept", "reject"].includes(decision) || values.minutes === undefined) throw new Error("decide needs a run, accept or reject, and --minutes");
      // The review is the one step an agent must not do for itself.
      if (!process.stdin.isTTY) throw new Error("decide has to be typed by a person in a terminal");
      store.decide(id, { decision, review_minutes: number(values.minutes, "minutes"), note: values.note });
      out(`${id}: ${decision}ed`);
    } else {
      const r = report(store.runs(), number(values["hourly-rate"], "hourly-rate"));
      out(`Runs: ${r.runs} (${r.accepted} accepted, ${r.rejected} rejected, ${r.stopped} stopped, ${r.waiting_for_review} waiting for review, ${r.running} running)`);
      out(`Agent cost, all runs: ${usd(r.agent_usd)}${r.attempts_with_unknown_cost ? `, plus ${r.attempts_with_unknown_cost} attempt(s) with unknown cost` : ""}`);
      out(`Review time: ${r.review_minutes} min`);
      out(`Cost per accepted change: ${r.cost_per_accepted_change === null ? "none accepted yet" : `${usd(r.cost_per_accepted_change)} (${r.includes})`}`);
    }
  } finally {
    store.close();
  }
}

main().catch((error) => {
  process.stderr.write(`ctl: ${error.message}\n`);
  process.exitCode = 1;
});
