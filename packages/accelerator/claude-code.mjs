// Adapter for Claude Code. launch() takes { cwd, prompt, taskId, attemptId, budgetUsd, model, port, dir, sandbox }
// and returns { child, stop(signal) }. The rest reads the vendor's own cost figures.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { normaliseClaudeCode } from "../../tools/cost-record.mjs";

const RUN_TASK = resolve(import.meta.dirname, "..", "..", "tools", "run-task.sh");

// Stops the whole process group, so nothing the agent started is left running.
export function onHost(command, args, options) {
  const child = spawn(command, args, options);
  return { child, stop: (signal) => process.kill(-child.pid, signal) };
}

export const claudeCode = {
  name: "claude-code",
  launch({ cwd, prompt, taskId, attemptId, budgetUsd, model, port, dir, sandbox }) {
    const args = [
      "-p", prompt, "--output-format", "stream-json", "--verbose", "--max-budget-usd", String(budgetUsd),
      // Only the project's own settings, and file and shell tools: no web, no messaging, no MCP servers.
      "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands",
      "--tools", "Bash,Read,Edit,Write", "--permission-mode", "acceptEdits",
      // In the sandbox the container is the limit, so any command may run there.
      "--allowedTools", ...(sandbox ? ["Bash"] : ["Bash(npm:*)", "Bash(node:*)", "Bash(git:*)"]),
      ...(model ? ["--model", model] : []),
    ];
    const { child, stop } = sandbox ? sandbox.spawn(attemptId, ["claude", ...args], {
      CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json", OTEL_LOGS_EXPORT_INTERVAL: "500",
      OTEL_RESOURCE_ATTRIBUTES: `ctl.task_id=${taskId},ctl.attempt_id=${attemptId}`,
    }) : onHost(RUN_TASK, [taskId, attemptId, "claude", ...args], {
      cwd, detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CTL_ATTEMPTS_DIR: dir, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_LOGS_EXPORT_INTERVAL: "500" },
    });
    child.stdout.pipe(createWriteStream(join(dir, `${attemptId}.transcript.jsonl`)));
    child.stderr.pipe(createWriteStream(join(dir, `${attemptId}.stderr.txt`)));
    return { child, stop };
  },
  // Live usage, from the telemetry the vendor sends as it works.
  usage: (lines, taskId, attemptId) => normaliseClaudeCode(lines, { task: taskId, attempt: attemptId }),
  // How many model calls the telemetry reported, in this run so far.
  calls: (file) => (existsSync(file) ? (readFileSync(file, "utf8").match(/"stringValue":"claude_code\.api_request"/g) ?? []).length : 0),
  // The total Claude Code reports when it ends, and whether its own spending cap stopped it.
  final(dir, attemptId) {
    const file = join(dir, `${attemptId}.transcript.jsonl`);
    const results = !existsSync(file) ? [] : readFileSync(file, "utf8").split("\n").flatMap((line) => {
      try {
        const event = JSON.parse(line);
        return event.type === "result" ? [event] : [];
      } catch {
        return []; // a killed run can end mid-line
      }
    });
    const last = results.at(-1);
    return { usd: last?.total_cost_usd ?? null, capped: last?.subtype === "error_max_budget_usd" };
  },
};
