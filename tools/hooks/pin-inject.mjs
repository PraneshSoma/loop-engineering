#!/usr/bin/env node
// SessionStart hook (Claude Code and Codex share this I/O shape).
// On startup, resume and especially after compaction, it re-states the task's pins and
// acceptance criteria so they survive the summary. This is early reach only:
// ctl-verify judges the commit whether or not this hook ran.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const contractPath = join(root, "task-contract.json");

if (!existsSync(contractPath)) process.exit(0);
const contract = JSON.parse(readFileSync(contractPath, "utf8"));
const claimsPath = join(root, "context", "claims.json");
const claims = existsSync(claimsPath) ? JSON.parse(readFileSync(claimsPath, "utf8")).claims ?? [] : [];

const lines = [
  `Task ${contract.task_id}: ${contract.goal}`,
  "Constraints that must still hold at commit:",
  ...(contract.pins ?? []).map((p) => `- [${p.pin_id}] ${p.constraint ?? JSON.stringify(p.verifier)}`),
  ...claims.map((c) => `- [${c.id}] ${c.text}`),
  "Acceptance criteria (checked by an independent verifier against the commit):",
  ...(contract.acceptance ?? []).map((a) => `- [${a.id}] ${a.text}`),
  `Protected paths (changes are rejected): ${(contract.protected_paths ?? []).join(", ")}`,
  "Before reading files outside your context packet, record why: node .ctl/hooks/note-reason.mjs <path> \"<reason>\"",
];
if (input.source === "compact") lines.unshift("Context was compacted; these task constraints are restated in full.");

process.stdout.write(
  JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } }),
);
