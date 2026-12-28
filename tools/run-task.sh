#!/usr/bin/env bash
# Launches one attempt at a task with attribution the agent cannot set for itself.
# Claude Code ignores OTEL_* settings in project .claude/settings.json, so the task
# and attempt ids have to come from the launching environment.
#
#   tools/run-task.sh <task-id> <attempt-id> claude [claude args...]
#   tools/run-task.sh <task-id> <attempt-id> codex  "<prompt>"
#
# Claude Code: start a local collector first (tools/telemetry/otelcol-file.yaml);
# usage lands in .ctl/attempts/otel.jsonl, tagged with ctl.task_id and ctl.attempt_id.
# Codex: usage events are captured from `codex exec --json` into .ctl/attempts/<attempt>.codex.jsonl.
#
# Not yet exercised against live CLIs: run the telemetry spike (docs/thin-slice-runbook.md, step 0b).
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "usage: $0 <task-id> <attempt-id> claude|codex [args...]" >&2
  exit 1
fi
task_id="$1"; attempt_id="$2"; vendor="$3"; shift 3
[[ "$task_id" =~ ^[A-Za-z][A-Za-z0-9]*-[0-9]+$ ]] || { echo "bad task id: $task_id" >&2; exit 1; }
[[ "$attempt_id" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad attempt id: $attempt_id" >&2; exit 1; }

mkdir -p .ctl/attempts
export CTL_TASK_ID="$task_id" CTL_ATTEMPT_ID="$attempt_id"

case "$vendor" in
  claude)
    export CLAUDE_CODE_ENABLE_TELEMETRY=1
    export OTEL_LOGS_EXPORTER=otlp
    export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
    export OTEL_EXPORTER_OTLP_ENDPOINT="${OTEL_EXPORTER_OTLP_ENDPOINT:-http://localhost:4318}"
    export OTEL_RESOURCE_ATTRIBUTES="ctl.task_id=${task_id},ctl.attempt_id=${attempt_id}"
    exec claude "$@"
    ;;
  codex)
    codex exec --json "$@" | tee ".ctl/attempts/${attempt_id}.codex.jsonl"
    ;;
  *)
    echo "vendor must be claude or codex" >&2
    exit 1
    ;;
esac
