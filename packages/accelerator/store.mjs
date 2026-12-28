// The accelerator's record: tasks, runs, attempts, evidence, decisions and every state change,
// in one local SQLite file. Evidence files stay on disk; the database keeps their digest.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";

// node:sqlite ships with Node but still warns that it's experimental. Hide only that warning.
const emit = process.emitWarning;
process.emitWarning = (warning, ...rest) => (String(warning).includes("SQLite") ? undefined : emit.call(process, warning, ...rest));
const { DatabaseSync } = await import("node:sqlite");
process.emitWarning = emit;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  repo TEXT NOT NULL, task_id TEXT NOT NULL, goal TEXT NOT NULL, contract TEXT NOT NULL, contract_sha256 TEXT NOT NULL,
  PRIMARY KEY (repo, task_id, contract_sha256));
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, repo TEXT NOT NULL, task_id TEXT NOT NULL, contract_sha256 TEXT NOT NULL, base TEXT NOT NULL,
  vendor TEXT NOT NULL, model TEXT, budget_usd REAL NOT NULL, max_attempts INTEGER NOT NULL, pid INTEGER,
  sandbox TEXT,
  state TEXT NOT NULL CHECK (state IN ('running', 'ready', 'stopped', 'accepted', 'rejected')),
  reason TEXT, branch TEXT, head TEXT, started_at TEXT NOT NULL, ended_at TEXT);
CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, n INTEGER NOT NULL, started_at TEXT NOT NULL, ended_at TEXT,
  exit_code INTEGER, cost_usd REAL, uncached_input INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER,
  verdict TEXT, failed_checks TEXT);
CREATE TABLE IF NOT EXISTS evidence (
  run_id TEXT NOT NULL REFERENCES runs, attempt_id TEXT, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS decisions (
  run_id TEXT PRIMARY KEY REFERENCES runs, decision TEXT NOT NULL CHECK (decision IN ('accept', 'reject')),
  review_minutes REAL NOT NULL CHECK (review_minutes >= 0), note TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, at TEXT NOT NULL, event TEXT NOT NULL, detail TEXT);
`;

const now = () => new Date().toISOString();
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

export function openStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'sandbox'").get()) db.exec("ALTER TABLE runs ADD COLUMN sandbox TEXT");

  const insert = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k] ?? null));
  };
  const update = (table, key, id, row) => {
    const keys = Object.keys(row);
    db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${key} = ?`).run(...keys.map((k) => row[k] ?? null), id);
  };
  const event = (run_id, name, detail) => insert("events", { run_id, at: now(), event: name, detail: detail === undefined ? null : JSON.stringify(detail) });

  // A run whose process is gone (a crash, a closed laptop) must not look as if it's still going.
  for (const { run_id, pid } of db.prepare("SELECT run_id, pid FROM runs WHERE state = 'running'").all()) {
    if (alive(pid)) continue;
    update("runs", "run_id", run_id, { state: "stopped", reason: "interrupted", ended_at: now() });
    event(run_id, "stopped", { reason: "interrupted" });
  }

  return {
    close: () => db.close(),
    event,
    startRun({ goal, contract, ...run }) {
      db.prepare("INSERT OR IGNORE INTO tasks VALUES (?, ?, ?, ?, ?)").run(run.repo, run.task_id, goal, contract, run.contract_sha256);
      insert("runs", { ...run, pid: process.pid, state: "running", started_at: now() });
      event(run.run_id, "started", { budget_usd: run.budget_usd, max_attempts: run.max_attempts });
    },
    startAttempt(row) {
      insert("attempts", { ...row, started_at: now() });
      event(row.run_id, "attempt_started", { n: row.n });
    },
    endAttempt(attempt_id, row) {
      update("attempts", "attempt_id", attempt_id, { ...row, ended_at: now() });
    },
    evidence(run_id, attempt_id, kind, file) {
      insert("evidence", { run_id, attempt_id, kind, path: file, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") });
    },
    endRun(run_id, { state, reason, ...rest }) {
      update("runs", "run_id", run_id, { state, reason, ...rest, ended_at: now() });
      event(run_id, state, { reason });
    },
    decide(run_id, { decision, review_minutes, note }) {
      const run = db.prepare("SELECT state FROM runs WHERE run_id = ?").get(run_id);
      if (!run) throw new Error(`no run called ${run_id}`);
      if (run.state !== "ready") throw new Error(`${run_id} is ${run.state}. Only a run that is ready can be decided.`);
      insert("decisions", { run_id, decision, review_minutes, note, at: now() });
      update("runs", "run_id", run_id, { state: decision === "accept" ? "accepted" : "rejected" });
      event(run_id, "decided", { decision, review_minutes });
    },
    runs: () => db.prepare(`SELECT r.*, (SELECT SUM(cost_usd) FROM attempts a WHERE a.run_id = r.run_id) AS cost_usd,
      (SELECT COUNT(*) FROM attempts a WHERE a.run_id = r.run_id) AS attempts,
      (SELECT COUNT(*) FROM attempts a WHERE a.run_id = r.run_id AND cost_usd IS NULL) AS unknown_costs,
      (SELECT review_minutes FROM decisions d WHERE d.run_id = r.run_id) AS review_minutes
      FROM runs r ORDER BY started_at`).all(),
    details: (run_id) => ({
      run: db.prepare("SELECT * FROM runs WHERE run_id = ?").get(run_id),
      attempts: db.prepare("SELECT * FROM attempts WHERE run_id = ? ORDER BY n").all(run_id),
      evidence: db.prepare("SELECT * FROM evidence WHERE run_id = ?").all(run_id),
      decision: db.prepare("SELECT * FROM decisions WHERE run_id = ?").get(run_id),
      events: db.prepare("SELECT at, event, detail FROM events WHERE run_id = ? ORDER BY id").all(run_id),
    }),
  };
}

// Every run counts, including stopped and rejected ones: failures are part of the price of a success.
export function report(runs, hourlyRate) {
  const count = (state) => runs.filter((r) => r.state === state).length;
  const agent = runs.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0);
  const minutes = runs.reduce((sum, r) => sum + (r.review_minutes ?? 0), 0);
  const accepted = count("accepted");
  const total = hourlyRate === undefined ? agent : agent + (minutes / 60) * hourlyRate;
  return {
    runs: runs.length, accepted, rejected: count("rejected"), stopped: count("stopped"), waiting_for_review: count("ready"), running: count("running"),
    agent_usd: agent, review_minutes: minutes, attempts_with_unknown_cost: runs.reduce((n, r) => n + r.unknown_costs, 0),
    cost_per_accepted_change: accepted ? total / accepted : null,
    includes: hourlyRate === undefined ? "agent cost only" : "agent cost and review time",
  };
}
