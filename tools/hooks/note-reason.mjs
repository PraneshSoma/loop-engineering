#!/usr/bin/env node
// Records why the agent widened its context beyond the packet:
//   node .ctl/hooks/note-reason.mjs <path> "<reason>"
// ctl-verify accepts an out-of-packet read once a reason exists for that path.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [path, ...words] = process.argv.slice(2);
const reason = words.join(" ").trim();
if (!path || !reason) {
  process.stderr.write('usage: note-reason.mjs <path> "<reason>"\n');
  process.exit(1);
}
const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
mkdirSync(join(root, ".ctl"), { recursive: true });
appendFileSync(join(root, ".ctl", "pulls.ndjson"), `${JSON.stringify({ path, reason, at: new Date().toISOString(), via: "reason" })}\n`);
