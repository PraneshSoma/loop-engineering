// Copies a task's fixture. A `.base` file names a shared codebase to copy first.
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");

export function copyFixture(task, root) {
  const marker = join(FIXTURES, task, ".base");
  if (existsSync(marker)) cpSync(join(FIXTURES, readFileSync(marker, "utf8").trim()), root, { recursive: true });
  cpSync(join(FIXTURES, task), root, { recursive: true });
  rmSync(join(root, ".base"), { force: true });
}
