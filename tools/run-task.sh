#!/usr/bin/env bash
# Launches one attempt at a task with attribution the agent cannot set for itself.
# Claude Code ignores OTEL_* settings in project .claude/settings.json, so the task
# and attempt ids have to come from the launching environment.
#
#   tools/run-task.sh <task-id> <attempt-id> claude [claude args...]
#   tools/run-task.sh <task-id> <attempt-id> codex  "<prompt>"
#
# Claude Code: start a local collector first (tools/telemetry/otelcol-file.yaml);
# or, without installing one, node tools/telemetry/receive.mjs <out.jsonl>.
# Usage lands in .ctl/attempts/otel.jsonl, tagged with ctl.task_id and ctl.attempt_id.
# Codex: usage events are captured from `codex exec --json` into .ctl/attempts/<attempt>.codex.jsonl.
#
# Start and end times land in <attempt>.time.json. Set CTL_ATTEMPTS_DIR to keep all of this
# outside the agent's workspace; it is not passed on to the agent.
#
# Exercised live with Claude Code 2.1.358. Not yet exercised with Codex.
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "usage: $0 <task-id> <attempt-id> claude|codex [args...]" >&2
  exit 1
fi
task_id="$1"; attempt_id="$2"; vendor="$3"; shift 3
[[ "$task_id" =~ ^[A-Za-z][A-Za-z0-9]*-[0-9]+$ ]] || { echo "bad task id: $task_id" >&2; exit 1; }
[[ "$attempt_id" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad attempt id: $attempt_id" >&2; exit 1; }

attempts_dir="${CTL_ATTEMPTS_DIR:-.ctl/attempts}"
unset CTL_ATTEMPTS_DIR
mkdir -p "$attempts_dir"
now() { node -p 'new Date().toISOString()'; }
started_at="$(now)"
status=0
export CTL_TASK_ID="$task_id" CTL_ATTEMPT_ID="$attempt_id"

case "$vendor" in
  claude)
    export CLAUDE_CODE_ENABLE_TELEMETRY=1
    export OTEL_LOGS_EXPORTER=otlp
    export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
    export OTEL_EXPORTER_OTLP_ENDPOINT="${OTEL_EXPORTER_OTLP_ENDPOINT:-http://localhost:4318}"
    export OTEL_RESOURCE_ATTRIBUTES="ctl.task_id=${task_id},ctl.attempt_id=${attempt_id}"
    claude "$@" || status=$?
    ;;
  codex)
    codex exec --json "$@" | tee "$attempts_dir/${attempt_id}.codex.jsonl" || status=$?
    ;;
  *)
    echo "vendor must be claude or codex" >&2
    exit 1
    ;;
esac

printf '{ "task_id": "%s", "attempt_id": "%s", "started_at": "%s", "ended_at": "%s", "exit_code": %d }\n' \
  "$task_id" "$attempt_id" "$started_at" "$(now)" "$status" > "$attempts_dir/${attempt_id}.time.json"
exit "$status"
