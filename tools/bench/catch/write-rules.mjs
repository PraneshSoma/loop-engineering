#!/usr/bin/env node
// Asks an agent to turn a task's written rules into tests, from the unsolved project alone.
// It never sees a solution, the hidden tests or any bad change. Live, billed runs.
//
//   node tools/bench/catch/write-rules.mjs [--model <id>]
//
// The reference solution must pass. If it doesn't, the agent gets the output and up to two more tries.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HERE, RULES, TASKS, agent, applyDiff, makeBase, reference } from "./workspace.mjs";

const PROMPT = `Someone is about to do the task in TASK.md. Before they start, turn the rules their change must follow into tests.

Read TASK.md, task-contract.json, the files in context/, any decision record the contract names (pipeline/adr/), and the code.
Write ${RULES}: one test for each written rule that the existing tests don't check. Test behaviour through functions
and files that exist today, with more than one example per rule. Any correct solution must pass, however it is written.
Run the product code in a separate process, as the existing acceptance tests do. Start each test with test( at the beginning of a line.
Put everything in that one file and change nothing else. Don't do the task: tests for behaviour that is still missing should fail for now.`;

const model = process.argv.includes("--model") ? process.argv[process.argv.indexOf("--model") + 1] : undefined;
mkdirSync(join(HERE, "rules"), { recursive: true });
let cost = 0;
await Promise.all(TASKS.map(async (task) => {
  const { root, clean } = makeBase(task);
  try {
    let turn = await agent(root, PROMPT, { model });
    for (let tries = 1; ; tries += 1) {
      cost += turn.cost;
      const file = join(HERE, "rules", `${task}.test.js`);
      copyFileSync(join(root, RULES), file);
      const solved = makeBase(task, { rules: true });
      applyDiff(solved.root, reference(task));
      const env = { PATH: process.env.PATH, HOME: process.env.HOME };
      const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", RULES], { cwd: solved.root, encoding: "utf8", timeout: 60_000, env });
      solved.clean();
      if (run.status === 0) {
        process.stdout.write(`${task}: ${run.stdout.match(/^# pass (\d+)$/m)?.[1]} rule test(s), accepted on try ${tries}\n`);
        return;
      }
      if (tries === 3) throw new Error(`still fails on a correct solution:\n${run.stdout.slice(0, 3000)}`);
      turn = await agent(root, `A correct solution fails your tests, so they ask for something the rules don't. Fix ${RULES}. The output was:\n${run.stdout.slice(0, 6000)}`, { model, session: turn.session });
    }
  } catch (error) {
    process.stdout.write(`${task}: ${error.message}\n`);
  } finally {
    clean();
  }
}));
process.stdout.write(`list-price cost: $${cost.toFixed(2)}\n`);
