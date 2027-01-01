#!/usr/bin/env node
// ctl: run a coding task under a budget, verify it independently, and keep the record.
//
//   ctl run --repo <path> --budget-usd <n> [--contract task-contract.json]
//           [--attempts 3] [--timeout-min 15] [--model <id>] [--trusted: no sandbox]
//           [--search keyword|meaning|both: give the agent the most relevant parts of the repo]
//           [--memory: give the agent approved lessons from earlier runs in this repo]
//   ctl search "<question>" --repo <path> [--search keyword|meaning|both]
//   ctl list
//   ctl lessons
//   ctl lesson approve <id> [--text "..."] | retire <id> | add --repo <path> --text "..."
//   ctl show <run>
//   ctl decide <run> accept|reject --minutes <n> [--note "..."]
//   ctl report [--hourly-rate <n>]
//
// Everything is kept in ~/.ctl, or in $CTL_HOME.
// Exit codes for run: 0 ready for review, 2 stopped, 1 usage or internal error.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { claudeCode } from "./claude-code.mjs";
import { runTask } from "./run.mjs";
import { credentialFrom, dockerProblem, ensureImage } from "./sandbox/sandbox.mjs";
import { findPieces } from "../knowledge/context.mjs";
import { checkLesson } from "./memory.mjs";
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
// Reviews and lessons are the steps an agent must not do for itself.
const byHand = (what) => {
  if (!process.stdin.isTTY) throw new Error(`${what} has to be typed by a person in a terminal`);
};
const out = (text) => process.stdout.write(`${text}\n`);

async function main() {
  const { positionals: [command, id, decision], values } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries([...["repo", "budget-usd", "contract", "attempts", "timeout-min", "model", "minutes", "note", "hourly-rate", "search", "text"].map((n) => [n, { type: "string" }]), ["trusted", { type: "boolean" }], ["memory", { type: "boolean" }]]),
  });
  if (!["run", "search", "list", "show", "decide", "lessons", "lesson", "report"].includes(command)) throw new Error("use one of: run, search, list, show, decide, lessons, lesson, report");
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
        search: values.search, memory: values.memory, model: values.model, adapter: claudeCode, log: out,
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
      byHand("decide");
      store.decide(id, { decision, review_minutes: number(values.minutes, "minutes"), note: values.note });
      out(`${id}: ${decision}ed`);
      if (decision === "reject" && values.note) out("Your note is saved as a draft lesson. See: ctl lessons");
    } else if (command === "lessons") {
      const lessons = store.lessons();
      if (!lessons.length) out("No lessons yet. A failed check or a rejection with a note leaves a draft here.");
      for (const l of lessons) out(`${l.id}  ${l.state}${l.used ? `, used in ${l.used} run(s), ${l.first_time} verified first time` : ""}  ${l.repo}\n   ${l.text ?? `what happened: ${l.draft}`}`);
    } else if (command === "lesson") {
      byHand("lesson");
      if (id === "add") {
        const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: resolve(values.repo ?? "."), encoding: "utf8" });
        if (!values.repo || top.status !== 0) throw new Error("lesson add needs --repo with a git repository");
        out(`lesson ${store.addLesson(top.stdout.trim(), checkLesson(values.text))} approved`);
      } else if (id === "approve" && decision) {
        const { draft, state } = store.lessons().find((l) => l.id === Number(decision)) ?? {};
        // A reviewer's note can be a lesson as it stands. A check's output only says what broke.
        const note = state === "draft" && draft?.startsWith("rejected in review: ") ? draft.slice(20) : undefined;
        store.approveLesson(Number(decision), checkLesson(values.text ?? note));
        out(`lesson ${decision} approved`);
      } else if (id === "retire" && decision) {
        store.retireLesson(Number(decision));
        out(`lesson ${decision} retired`);
      } else throw new Error("use: lesson approve <id>, lesson retire <id> or lesson add");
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
