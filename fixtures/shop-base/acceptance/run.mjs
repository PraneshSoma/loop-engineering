// Runs a snippet against the shop in a separate process and returns what it passes to done().
// The code under test never runs inside the test process, so it can't end the run early.
import { spawnSync } from "node:child_process";

export function run(snippet) {
  const root = new URL("..", import.meta.url).href;
  const script = `const load = (path) => import(${JSON.stringify(root)} + path);
const done = (value) => process.stdout.write(JSON.stringify(value));
${snippet}`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) throw new Error(result.stderr || `exit ${result.status}`);
  return JSON.parse(result.stdout);
}
