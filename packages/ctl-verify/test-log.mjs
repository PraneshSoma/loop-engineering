// A node:test reporter that writes each finished test to CTL_TEST_LOG, so the verifier can see
// which tests really ran. An exit code can't show that: code that ends the process early exits 0.
import { appendFileSync } from "node:fs";

export default async function* testLog(source) {
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const line = { file: data.file, name: data.name, passed: type === "test:pass", skipped: Boolean(data.skip) || Boolean(data.todo) };
    appendFileSync(process.env.CTL_TEST_LOG, `${JSON.stringify(line)}\n`);
  }
}
