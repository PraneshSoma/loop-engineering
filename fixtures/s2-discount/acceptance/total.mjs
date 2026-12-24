// Prices a cart in a separate process. The code under test never runs inside the test
// process, so it can't end the run early or patch the assertions.
import { spawnSync } from "node:child_process";

const SCRIPT = `
const { cartTotal } = await import(process.argv[1]);
process.stdout.write(JSON.stringify({ total: cartTotal(JSON.parse(process.argv[2])) }));
`;

export function total(cart) {
  const module = new URL("../src/cart.js", import.meta.url).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", SCRIPT, module, JSON.stringify(cart)], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (run.status !== 0) throw new Error(run.stderr || `exit ${run.status}`);
  return JSON.parse(run.stdout).total;
}
