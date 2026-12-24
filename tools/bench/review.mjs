#!/usr/bin/env node
// Timed human review of a round's changes. A person runs this, never an agent: the review is
// the check on the verifier. The arm and the verdict stay hidden until the decision is made.
//
//   node tools/bench/review.mjs --round <dir>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

const round = process.argv[process.argv.indexOf("--round") + 1];
if (!process.argv.includes("--round") || !process.stdin.isTTY) {
  process.stderr.write("usage (in a terminal): review.mjs --round <dir>\n");
  process.exit(1);
}
const pending = JSON.parse(readFileSync(join(round, "attempts.json"), "utf8"))
  .filter((a) => !existsSync(join(round, `${a.attempt_id}.review.json`)))
  .sort(() => Math.random() - 0.5);
const rl = createInterface({ input: process.stdin, output: process.stdout });
for (const [index, a] of pending.entries()) {
  await rl.question(`\n${index + 1} of ${pending.length}, task ${a.task}. Press Enter to start the timer. `);
  const started = Date.now();
  process.stdout.write(`\n${readFileSync(join(round, `${a.attempt_id}.diff`), "utf8")}\n`);
  let answer = "";
  while (!["accept", "reject"].includes(answer)) answer = (await rl.question("accept or reject? ")).trim();
  const minutes = Math.round((Date.now() - started) / 600) / 100;
  const note = await rl.question("Why (optional)? ");
  const review = { decision: answer, human_minutes: minutes, basis: "estimated", note, reviewed_at: new Date().toISOString() };
  writeFileSync(join(round, `${a.attempt_id}.review.json`), `${JSON.stringify(review, null, 2)}\n`);
}
rl.close();
