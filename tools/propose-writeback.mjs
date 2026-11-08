#!/usr/bin/env node
// Agent write-back as a proposal. Lessons an agent learns go to context/proposed/,
// which the packet builder never routes. An owner promotes a proposal by editing the
// real context layer in a separate, code-owner-reviewed PR.
//
//   node tools/propose-writeback.mjs --root <repo> --task <id> --layer engineering_context \
//        --title "<short title>" --body "<what was learned and the evidence>"
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ID_PATTERN } from "./lib/task-contract.mjs";

const LAYERS = new Set(["product_context", "engineering_context", "build_context"]);

export function proposeWriteback({ root, task, layer, title, body, now = new Date() }) {
  if (!ID_PATTERN.test(task ?? "")) throw new Error("--task must be a task id such as CVE-1");
  if (!LAYERS.has(layer)) throw new Error(`--layer must be one of ${[...LAYERS].join(", ")}`);
  if (!title?.trim() || !body?.trim()) throw new Error("--title and --body are required");
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  const dir = join(resolve(root), "context", "proposed");
  mkdirSync(dir, { recursive: true });
  let rel = `context/proposed/${task}-${slug}.md`;
  for (let n = 2; existsSync(join(resolve(root), rel)); n += 1) rel = `context/proposed/${task}-${slug}-${n}.md`;
  const content = [
    "---",
    "status: proposed",
    `task: ${task}`,
    `target_layer: ${layer}`,
    `proposed_at: ${now.toISOString()}`,
    "author: agent",
    "---",
    "",
    `# ${title.trim()}`,
    "",
    body.trim(),
    "",
    "_Not routed to any agent until an owner promotes it into the target layer._",
    "",
  ].join("\n");
  writeFileSync(join(resolve(root), rel), content);
  return rel;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, "")] = argv[i + 1];
  try {
    process.stdout.write(`${proposeWriteback({ root: args.root ?? ".", ...args })}\n`);
  } catch (error) {
    process.stderr.write(`propose-writeback: ${error.message}\n`);
    process.exitCode = 1;
  }
}
