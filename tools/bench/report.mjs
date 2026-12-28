#!/usr/bin/env node
// One table per round. Counts and medians only. Not built yet, from the benchmark spec's table:
// false rejects, CTL overhead, cold/warm split and main failure layer.
// Anything not collected yet shows as "pending", never as zero.
//
//   node tools/bench/report.mjs --round <dir> [--rate <review USD per hour>]
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCostRecord } from "../cost-record.mjs";

const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const sum = (list) => list.reduce((a, b) => a + b, 0);

export function summarise(attempts, rate) {
  const cells = new Map();
  for (const a of attempts) {
    const key = `${a.task}|${a.arm}`;
    cells.set(key, [...(cells.get(key) ?? []), a]);
  }
  return [...cells.values()].map((cell) => {
    const record = buildCostRecord({ task: cell[0].task_id, attempts: cell });
    const rows = record.attempts;
    const passed = rows.filter((r) => r.verdict?.overall === "VERIFIED" && r.holdout === "PASS");
    const needsReview = rows.filter((r) => r.verdict?.overall === "VERIFIED");
    const reviewed = needsReview.every((r) => r.review);
    const usd = rows.every((r) => r.usd.amount != null) ? sum(rows.map((r) => r.usd.amount)) : null;
    const minutes = sum(rows.map((r) => r.review?.human_minutes ?? 0));
    const accepted = reviewed ? record.accepted_outcomes : null;
    const { uncached_input: fresh, cache_read: read, cache_write: write } = record.totals.tokens;
    const per = (total) => (accepted === null || total === null ? null : accepted === 0 ? "undefined" : total / accepted);
    const allIn = rate === undefined || usd === null ? null : usd + (minutes / 60) * rate;
    return {
      task: cell[0].task,
      arm: cell[0].arm,
      runs: rows.length,
      verified: needsReview.length,
      machine_passed: passed.length,
      accepted,
      missed_defects: reviewed ? needsReview.filter((r) => r.holdout === "FAIL" || r.review.decision === "reject").length : null,
      median_wall_s: rows.every((r) => r.wall_ms != null) ? median(rows.map((r) => r.wall_ms)) / 1000 : null,
      model_usd: usd,
      model_usd_per_accepted: per(usd),
      review_min_per_accepted: per(minutes),
      all_in_usd_per_accepted: per(allIn),
      cache_hit_ratio: fresh + read + write ? read / (fresh + read + write) : null,
    };
  });
}

// attempts.json holds absolute paths from the machine that ran the round. Every file sits in
// the round folder, so look there and a copied round still reports.
export function loadRound(dir) {
  return JSON.parse(readFileSync(join(dir, "attempts.json"), "utf8")).map((a) => ({
    ...a,
    ...Object.fromEntries(["usage", "verdict", "holdout", "time", "review", "diff"].map((k) => [k, a[k] && join(dir, basename(a[k]))])),
  }));
}

const show = (v, digits = 2) => (v === null ? "pending" : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(digits)) : v);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const attempts = loadRound(arg("--round"));
  const cells = summarise(attempts, arg("--rate") ? Number(arg("--rate")) : undefined);
  const columns = Object.keys(cells[0]);
  const lines = [columns, columns.map(() => "---"), ...cells.map((c) => columns.map((k) => show(c[k], k.endsWith("_s") ? 1 : 3)))];
  process.stdout.write(`${lines.map((l) => `| ${l.join(" | ")} |`).join("\n")}\n`);
}
