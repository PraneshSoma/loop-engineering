#!/usr/bin/env node
// Makes the small project that docs/demo.md uses: node tools/demo-project.mjs <new folder>
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { copyFixture } from "./bench/fixture.mjs";

const [folder] = process.argv.slice(2);
if (!folder || existsSync(folder)) {
  console.error("Give the path of a folder that doesn't exist yet.");
  process.exit(1);
}
copyFixture("s2-discount", folder);
for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", "commit", "-qm", "Shop with a discount bug"]]) {
  const r = spawnSync("git", args, { cwd: folder, stdio: "inherit" });
  if (r.status !== 0) process.exit(1);
}
console.log(`Ready: ${resolve(folder)}`);
