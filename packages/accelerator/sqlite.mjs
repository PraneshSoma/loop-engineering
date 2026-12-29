// node:sqlite ships with Node but still warns that it's experimental. Hides only that warning.
const emit = process.emitWarning;
process.emitWarning = (warning, ...rest) => (String(warning).includes("SQLite") ? undefined : emit.call(process, warning, ...rest));
const { DatabaseSync } = await import("node:sqlite");
process.emitWarning = emit;

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return db;
}
