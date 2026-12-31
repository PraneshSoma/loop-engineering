// The accelerator's record: tasks, runs, attempts, evidence, decisions and every state change,
// in one local SQLite file. Evidence files stay on disk; the database keeps their digest.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { openDatabase } from "./sqlite.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  repo TEXT NOT NULL, task_id TEXT NOT NULL, goal TEXT NOT NULL, contract TEXT NOT NULL, contract_sha256 TEXT NOT NULL,
  PRIMARY KEY (repo, task_id, contract_sha256));
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, repo TEXT NOT NULL, task_id TEXT NOT NULL, contract_sha256 TEXT NOT NULL, base TEXT NOT NULL,
  vendor TEXT NOT NULL, model TEXT, budget_usd REAL NOT NULL, max_attempts INTEGER NOT NULL, pid INTEGER,
  sandbox TEXT, search TEXT, memory TEXT,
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
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL, run_id TEXT REFERENCES runs, draft TEXT, text TEXT,
  state TEXT NOT NULL CHECK (state IN ('draft', 'approved', 'retired')), created_at TEXT NOT NULL, decided_at TEXT,
  CHECK (state != 'approved' OR text IS NOT NULL));
CREATE TABLE IF NOT EXISTS lesson_uses (
  run_id TEXT NOT NULL REFERENCES runs, lesson_id INTEGER NOT NULL REFERENCES lessons, text TEXT NOT NULL, PRIMARY KEY (run_id, lesson_id));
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
  const db = openDatabase(path);
  db.exec(SCHEMA);
  for (const column of ["sandbox", "search", "memory"]) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = ?").get(column)) db.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`);
  }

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

  const draft = (run_id, repo, texts) => {
    for (const text of texts) {
      // The same failure again isn't a new draft, whatever was decided about it before.
      if (!db.prepare("SELECT 1 FROM lessons WHERE repo = ? AND draft = ?").get(repo, text)) insert("lessons", { repo, run_id, draft: text, state: "draft", created_at: now() });
    }
  };
  const lesson = (id) => {
    const row = db.prepare("SELECT * FROM lessons WHERE id = ?").get(id);
    if (!row) throw new Error(`no lesson ${id}`);
    return row;
  };

  return {
    close: () => db.close(),
    event,
    draft,
    addLesson(repo, text) {
      insert("lessons", { repo, text, state: "approved", created_at: now(), decided_at: now() });
      return db.prepare("SELECT last_insert_rowid() AS id").get().id;
    },
    approveLesson(id, text) {
      lesson(id);
      update("lessons", "id", id, { state: "approved", text, decided_at: now() });
    },
    retireLesson(id) {
      lesson(id);
      update("lessons", "id", id, { state: "retired", decided_at: now() });
    },
    approvedLessons: (repo) => db.prepare("SELECT id, text FROM lessons WHERE repo = ? AND state = 'approved' ORDER BY id").all(repo),
    useLessons(run_id, lessons) {
      for (const { id, text } of lessons) insert("lesson_uses", { run_id, lesson_id: id, text });
    },
    // How runs given each lesson went. "First time" means the first attempt was verified.
    lessons: () => db.prepare(`SELECT l.*, (SELECT COUNT(*) FROM lesson_uses u WHERE u.lesson_id = l.id) AS used,
      (SELECT COUNT(*) FROM lesson_uses u JOIN attempts a ON a.run_id = u.run_id AND a.n = 1 AND a.verdict = 'VERIFIED' WHERE u.lesson_id = l.id) AS first_time
      FROM lessons l ORDER BY id`).all(),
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
      const run = db.prepare("SELECT state, repo FROM runs WHERE run_id = ?").get(run_id);
      if (!run) throw new Error(`no run called ${run_id}`);
      if (run.state !== "ready") throw new Error(`${run_id} is ${run.state}. Only a run that is ready can be decided.`);
      insert("decisions", { run_id, decision, review_minutes, note, at: now() });
      update("runs", "run_id", run_id, { state: decision === "accept" ? "accepted" : "rejected" });
      event(run_id, "decided", { decision, review_minutes });
      if (decision === "reject" && note) draft(run_id, run.repo, [`rejected in review: ${note}`]);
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
      lessons: db.prepare("SELECT lesson_id, text FROM lesson_uses WHERE run_id = ?").all(run_id),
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
