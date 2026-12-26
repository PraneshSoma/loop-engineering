#!/usr/bin/env node
// Compares two arms on cost and time, one task at a time, using a rule fixed before the runs.
//
//   node tools/bench/compare.mjs --rounds <dir,dir,...> [--arms A0,A3]
//
// Test: exact two-sided Mann-Whitney on every run, correct or not. A task shows a difference
// when p < 0.05 / number of tasks. A finding needs the same direction in at least two tasks.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCostRecord } from "../cost-record.mjs";
import { loadRound } from "./report.mjs";

const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// Exact p-value by listing every way to split the pooled values. Fine for small groups.
export function mannWhitney(a, b) {
  const pooled = [...a, ...b];
  const u = (x, y) => x.reduce((n, p) => n + y.reduce((m, q) => m + (p > q ? 1 : p === q ? 0.5 : 0), 0), 0);
  const centre = (a.length * b.length) / 2;
  const seen = Math.abs(u(a, b) - centre);
  let extreme = 0;
  let total = 0;
  const pick = (start, chosen) => {
    if (chosen.length === a.length) {
      const inA = new Set(chosen);
      total += 1;
      const rest = pooled.filter((_, i) => !inA.has(i));
      if (Math.abs(u(chosen.map((i) => pooled[i]), rest) - centre) >= seen - 1e-9) extreme += 1;
      return;
    }
    for (let i = start; i < pooled.length; i += 1) pick(i + 1, [...chosen, i]);
  };
  pick(0, []);
  return extreme / total;
}

export function compare(tasks, alpha = 0.05) {
  const rows = [];
  for (const measure of ["usd", "seconds"]) {
    for (const [task, [base, other]] of Object.entries(tasks)) {
      const [x, y] = [base, other].map((runs) => runs.map((r) => r[measure]));
      const p = mannWhitney(x, y);
      const change = median(y) / median(x) - 1;
      rows.push({ measure, task, base: median(x), other: median(y), change, p, differs: p < alpha / Object.keys(tasks).length });
    }
  }
  const finding = (measure) => {
    const hits = rows.filter((r) => r.measure === measure && r.differs);
    const lower = hits.filter((r) => r.change < 0).length;
    return lower >= 2 ? "lower" : hits.length - lower >= 2 ? "higher" : "no finding";
  };
  return { rows, findings: { usd: finding("usd"), seconds: finding("seconds") } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
  const arms = arg("--arms", "A0,A3").split(",");
  const tasks = {};
  for (const attempt of arg("--rounds").split(",").flatMap(loadRound)) {
    const [row] = buildCostRecord({ task: attempt.task_id, attempts: [attempt] }).attempts;
    if (row.usd.amount === null || row.wall_ms === null) throw new Error(`${attempt.attempt_id} has no cost or time`);
    tasks[attempt.task] ??= arms.map(() => []);
    tasks[attempt.task][arms.indexOf(attempt.arm)].push({
      usd: row.usd.amount, seconds: row.wall_ms / 1000, correct: row.verdict?.overall === "VERIFIED" && row.holdout === "PASS",
    });
  }
  for (const [task, groups] of Object.entries(tasks)) {
    console.log(`${task}: ${groups.map((g, i) => `${arms[i]} ${g.filter((r) => r.correct).length} of ${g.length} correct`).join(", ")}`);
  }
  const { rows, findings } = compare(tasks);
  console.log(`\n| measure | task | ${arms[0]} median | ${arms[1]} median | change | p | differs |\n|---|---|---|---|---|---|---|`);
  for (const r of rows) {
    const show = (v) => v.toFixed(r.measure === "usd" ? 4 : 1);
    console.log(`| ${r.measure} | ${r.task} | ${show(r.base)} | ${show(r.other)} | ${(r.change * 100).toFixed(0)}% | ${r.p.toFixed(3)} | ${r.differs ? "yes" : "no"} |`);
  }
  console.log(`\n${arms[1]} cost: ${findings.usd}. ${arms[1]} time: ${findings.seconds}.`);
}
