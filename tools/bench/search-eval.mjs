#!/usr/bin/env node
// Scores the knowledge search on a project's own history. Each past fix gives a question (its
// commit message) and an answer (the source files it changed). The search sees the repository
// as it was just before the fix.
//
//   node tools/bench/search-eval.mjs --repo <full clone> --at <commit> --set dev|test --out rows.csv [--jobs 3]
//
// "test" is the newest 80 fixes and "dev" the ones before them. Tune on dev only.
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ensureModel, loadEmbedder } from "../../packages/knowledge/embed.mjs";
import { openIndex } from "../../packages/knowledge/search.mjs";

const TEST_SIZE = 80;
const MAX_FILES = 5; // larger commits are usually refactors
const { values } = parseArgs({ options: { repo: { type: "string" }, at: { type: "string" }, set: { type: "string" }, out: { type: "string" }, source: { type: "string", default: "src/" }, exclude: { type: "string", default: "" }, jobs: { type: "string", default: "1" }, part: { type: "string" } } });
if (!values.repo || !values.at || !["dev", "test"].includes(values.set)) throw new Error("--repo, --at and --set dev|test are required");
const git = (...args) => {
  const r = spawnSync("git", args, { cwd: values.repo, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
};

// Newest first: { sha, message, files changed in the source folder }.
const history = git("log", "--no-merges", "--no-renames", "--format=%x01%H%x02%B%x02", "--name-status", values.at).split("\x01").slice(1).map((entry) => {
  const [sha, message, names] = entry.split("\x02");
  const files = names.trim().split("\n").filter(Boolean).map((l) => l.split("\t")).filter(([, p]) => p.startsWith(values.source));
  return { sha, message: message.trim(), changed: files.map(([, p]) => p), existing: files.filter(([s]) => s === "M").map(([, p]) => p) };
});
// Trailers and issue numbers aren't part of the description.
const question = (message) => message.split("\n").filter((l) => !/^(co-authored-by|signed-off-by|reviewed-by):/i.test(l)).join("\n").replace(/^fix(\([^)]*\))?!?:\s*/i, "").replace(/\(?(fixes |closes )?#\d+\)?/gi, "").trim();
const fixes = history.map((c, at) => ({ ...c, at })).filter((c) => /^fix/i.test(c.message) && c.existing.length > 0 && c.changed.length <= MAX_FILES);
const chosen = values.set === "test" ? fixes.slice(0, TEST_SIZE) : fixes.slice(TEST_SIZE);

const home = process.env.CTL_HOME ?? join(homedir(), ".ctl");
const model = await ensureModel(home, console.error);
const jobs = Number(values.jobs);
const FILES = 5;
let rows = [];
async function scoreFix(fix, embed) {
  const index = await openIndex({ repo: values.repo, rev: `${fix.sha}~1`, embed, cachePath: join(home, "vectors.db"), exclude: values.exclude.split(",").filter(Boolean) });
  const row = { sha: fix.sha.slice(0, 10), answers: fix.existing.length };
  const score = (name, files) => {
    const found = fix.existing.filter((f) => files.slice(0, FILES).includes(f)).length;
    row[`${name}_hit`] = Number(found > 0);
    row[`${name}_recall`] = (found / fix.existing.length).toFixed(3);
  };
  for (const mode of ["keyword", "meaning", "both"]) {
    const pieces = await index.search(question(fix.message), { mode, limit: 100 });
    score(mode, [...new Set(pieces.map((p) => p.path))]);
    // What an agent would be given: the best 8 pieces.
    row[`${mode}_top8`] = Number(pieces.slice(0, 8).some((p) => fix.existing.includes(p.path)));
  }
  // The simplest rival: always name the files that had changed most often before this fix.
  const counts = new Map();
  for (const c of history.slice(fix.at + 1)) for (const f of c.changed) counts.set(f, (counts.get(f) ?? 0) + 1);
  const present = new Set(git("ls-tree", "-r", "--name-only", `${fix.sha}~1`).split("\n"));
  score("popular", [...counts].filter(([f]) => present.has(f)).sort((a, b) => b[1] - a[1]).map(([f]) => f));
  index.close();
  return row;
}
if (values.part !== undefined) {
  const embed = await loadEmbedder(model);
  for (const [i, fix] of chosen.entries()) if (i % jobs === Number(values.part)) rows.push([i, await scoreFix(fix, embed)]);
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}
rows = (await Promise.all(Array.from({ length: jobs }, (_, part) => new Promise((done, fail) => {
  const child = spawn(process.execPath, [process.argv[1], ...process.argv.slice(2), "--part", String(part)], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (c) => { text += c; });
  child.on("close", (code) => (code === 0 ? done(JSON.parse(text)) : fail(new Error(`part ${part} failed`))));
})))).flat().sort((a, b) => a[0] - b[0]).map(([, row]) => row);
const columns = Object.keys(rows[0]);
if (values.out) writeFileSync(values.out, `${[columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.join(",")).join("\n")}\n`);
const mean = (c) => rows.reduce((sum, r) => sum + Number(r[c]), 0) / rows.length;
console.log(`${values.set}: ${rows.length} fixes, ${rows.at(-1).sha} to ${rows[0].sha}`);
for (const c of columns.slice(2)) console.log(`${c.padEnd(16)} ${(100 * mean(c)).toFixed(1)}%`);
const only = (a, b) => rows.filter((r) => r[a] && !r[b]).length;
for (const [mine, rival] of [["keyword_hit", "popular_hit"], ["both_hit", "popular_hit"], ["both_top8", "keyword_top8"]]) {
  const [b, c] = [only(mine, rival), only(rival, mine)];
  // Exact two-sided McNemar test: are the disagreements one-sided?
  let tail = 0;
  for (let k = 0, p = 0.5 ** (b + c); k <= Math.min(b, c); p = (p * (b + c - k)) / (k + 1), k += 1) tail += p;
  console.log(`${mine} vs ${rival}: only the first ${b}, only the second ${c}, p = ${Math.min(1, 2 * tail).toFixed(4)}`);
}
