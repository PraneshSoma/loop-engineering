#!/usr/bin/env node
// PostToolUse hook: appends what the agent read to .ctl/pulls.ndjson.
// Best-effort by design. Claude Code exposes typed Read/Grep/Glob inputs, but Codex
// reads through the shell, so for Bash we record command tokens that name real files.
// ctl-verify treats a missing log as INCONCLUSIVE when the contract requires one.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const toolInput = input.tool_input ?? {};
const at = new Date().toISOString();

const toRepoPath = (p) => {
  const rel = isAbsolute(p) ? relative(root, p) : p;
  return rel.startsWith("..") ? undefined : rel.replace(/^\.\//, "");
};
const isFile = (rel) => {
  try {
    return statSync(join(root, rel)).isFile();
  } catch {
    return false;
  }
};

const entries = [];
const typedPath = toolInput.file_path ?? toolInput.path ?? toolInput.notebook_path;
if (typedPath) {
  const rel = toRepoPath(typedPath);
  if (rel) entries.push({ tool: input.tool_name, path: rel, at, via: "typed" });
}
if (typeof toolInput.command === "string") {
  const tokens = toolInput.command.split(/[\s|;&<>()]+/).map((t) => t.replace(/^['"]|['"]$/g, ""));
  for (const token of new Set(tokens)) {
    if (!token || token.startsWith("-")) continue;
    const rel = toRepoPath(token);
    if (rel && isFile(rel)) entries.push({ tool: input.tool_name, path: rel, at, via: "shell" });
  }
}

if (entries.length) {
  mkdirSync(join(root, ".ctl"), { recursive: true });
  appendFileSync(join(root, ".ctl", "pulls.ndjson"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
} else if (!existsSync(join(root, ".ctl", "pulls.ndjson"))) {
  // Create the log on first use so "no log" means the hook never ran.
  mkdirSync(join(root, ".ctl"), { recursive: true });
  appendFileSync(join(root, ".ctl", "pulls.ndjson"), "");
}
