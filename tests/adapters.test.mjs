// Step 7: the vendor adapter layer (emitter plus hooks), exercised with the hook
// stdin shapes Claude Code and Codex send. No live agent is involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emitAdapters } from "../tools/emit-adapters.mjs";
import { checkPulls } from "../packages/ctl-verify/checks.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function emittedRepo() {
  const root = join(mkdtempSync(join(tmpdir(), "ctl-adapters-")), "repo");
  cpSync(join(REPO, "fixtures", "s1-cve"), root, { recursive: true });
  emitAdapters({ root });
  return root;
}

const hook = (root, script, stdin) =>
  spawnSync(process.execPath, [join(root, ".ctl", "hooks", script)], {
    input: JSON.stringify(stdin),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });

const pulls = (root) =>
  readFileSync(join(root, ".ctl", "pulls.ndjson"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("emits AGENTS.md, CLAUDE.md and identical hook wiring for both vendors", () => {
  const root = emittedRepo();
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.match(agents, /P1\*\*: lib-x stays on major 2/);
  assert.equal(readFileSync(join(root, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
  const claude = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
  const codex = JSON.parse(readFileSync(join(root, ".codex", "hooks.json"), "utf8"));
  for (const config of [claude, codex]) {
    assert.equal(config.hooks.SessionStart[0].matcher, "startup|resume|compact");
    assert.equal(config.hooks.PostToolUse[0].matcher, "*");
  }
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /\.ctl\/pulls\.ndjson/);
});

test("AGENTS.md names the packet only when the task has one", () => {
  const root = emittedRepo();
  const read = () => readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.doesNotMatch(read(), /context packet/);
  emitAdapters({ root, packet: "pipeline/.context/CVE-1/codegen.json", force: true });
  assert.match(read(), /Read the context packet first: `pipeline\/\.context\/CVE-1\/codegen\.json`/);
});

test("refuses to overwrite existing adapter files without --force", () => {
  const root = emittedRepo();
  assert.throws(() => emitAdapters({ root }), /Refusing to overwrite/);
  assert.doesNotThrow(() => emitAdapters({ root, force: true }));
});

test("after compaction the pins are restated in additionalContext", () => {
  const root = emittedRepo();
  const result = hook(root, "pin-inject.mjs", { hook_event_name: "SessionStart", source: "compact", cwd: root });
  assert.equal(result.status, 0);
  const out = JSON.parse(result.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /compacted/);
  assert.match(out.hookSpecificOutput.additionalContext, /\[P1\] lib-x stays on major 2/);
  assert.match(out.hookSpecificOutput.additionalContext, /\[C1\]/);
});

test("pull log records typed reads (Claude Code) and shell reads (Codex)", () => {
  const root = emittedRepo();
  hook(root, "pull-log.mjs", { tool_name: "Read", tool_input: { file_path: join(root, "src", "lockfile.js") }, cwd: root });
  hook(root, "pull-log.mjs", { tool_name: "Bash", tool_input: { command: "cat context/CONTEXT.md | head -5" }, cwd: root });
  const log = pulls(root);
  assert.deepEqual(log.map((e) => [e.path, e.via]), [["src/lockfile.js", "typed"], ["context/CONTEXT.md", "shell"]]);
});

test("a recorded reason makes an out-of-packet read acceptable to the verifier", () => {
  const root = emittedRepo();
  hook(root, "pull-log.mjs", { tool_name: "Read", tool_input: { file_path: "src/lockfile.js" }, cwd: root });
  const contract = JSON.parse(readFileSync(join(root, "task-contract.json"), "utf8"));
  const packet = { sources: [{ path: "context/CONTEXT.md" }] };
  assert.equal(checkPulls({ contract, packet, pulls: pulls(root) })[0].status, "INCONCLUSIVE");
  spawnSync(process.execPath, [join(root, ".ctl", "hooks", "note-reason.mjs"), "src/lockfile.js", "see how versions are read"], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  assert.equal(checkPulls({ contract, packet, pulls: pulls(root) })[0].status, "PASS");
});
