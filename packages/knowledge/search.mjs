// Searches a repository at one commit, by keyword (BM25) and by meaning (vectors), and combines
// the two rankings. Keywords find exact names. Meaning finds text that uses other words.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { openDatabase } from "../accelerator/sqlite.mjs";
import { MODEL } from "./embed.mjs";
import { readChunks } from "./chunks.mjs";

const DEPTH = 50; // how far down each ranking to look
const K = 60; // the usual constant for reciprocal rank fusion
// Chosen on past fixes in one project (docs/knowledge-search.md).
const MEANING_WEIGHT = 0.5;
const PER_FILE = 2; // pieces from one file, so a long file can't fill the results
// Tests and docs repeat the words of the code they cover, and crowd it out.
const SUPPORTING = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.|\.(md|mdx|markdown)$/;
const pathWeight = (path) => (SUPPORTING.test(path) ? 0.5 : 1);

const digest = (text) => createHash("sha256").update(text).digest("hex");
// "parseFlowMap" is also found by "flow map".
const words = (text) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_-]/g, " ");
const terms = (query) => [...new Set(`${query} ${words(query)}`.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];

// Positions of the texts that share words with the query, best first.
export function rankTexts(texts, query) {
  const match = terms(query).map((t) => `"${t}"`).join(" OR ");
  if (!match) return [];
  const db = openDatabase(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE texts USING fts5(text, tokenize = 'porter unicode61')");
    texts.forEach((t, i) => db.prepare("INSERT INTO texts (rowid, text) VALUES (?, ?)").run(i + 1, `${t} ${words(t)}`));
    return db.prepare("SELECT rowid FROM texts WHERE texts MATCH ? ORDER BY bm25(texts), rowid").all(match).map((r) => r.rowid - 1);
  } finally {
    db.close();
  }
}

// Vectors are kept by content, so a new commit only costs the pieces that changed.
export async function embedAll(texts, embed, cachePath) {
  mkdirSync(dirname(cachePath), { recursive: true });
  const db = openDatabase(cachePath);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS vectors (model TEXT, sha256 TEXT, vector BLOB NOT NULL, PRIMARY KEY (model, sha256))");
    const get = db.prepare("SELECT vector FROM vectors WHERE model = ? AND sha256 = ?");
    const put = db.prepare("INSERT OR REPLACE INTO vectors VALUES (?, ?, ?)");
    const keys = texts.map(digest);
    const missing = [...new Map(keys.map((k, i) => [k, i])).entries()].filter(([k]) => !get.get(MODEL, k));
    const fresh = missing.length ? await embed(missing.map(([, i]) => texts[i])) : [];
    db.exec("BEGIN");
    missing.forEach(([k], i) => put.run(MODEL, k, new Uint8Array(fresh[i].buffer)));
    db.exec("COMMIT");
    return keys.map((k) => new Float32Array(new Uint8Array(get.get(MODEL, k).vector).buffer));
  } finally {
    db.close();
  }
}

// Without `embed`, only keywords are used.
export async function openIndex({ repo, rev, embed, cachePath, exclude }) {
  const chunks = readChunks(repo, rev, { exclude });
  const db = openDatabase(":memory:");
  db.exec("CREATE VIRTUAL TABLE pieces USING fts5(path, text, tokenize = 'porter unicode61')");
  const insert = db.prepare("INSERT INTO pieces (rowid, path, text) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  chunks.forEach((c, i) => insert.run(i + 1, `${c.path} ${words(c.path)}`, `${c.text} ${words(c.text)}`));
  db.exec("COMMIT");
  const vectors = embed ? await embedAll(chunks.map((c) => `${c.path}\n${c.text}`), embed, cachePath) : undefined;

  const byKeyword = (query) => {
    const match = terms(query).map((t) => `"${t}"`).join(" OR ");
    return match ? db.prepare("SELECT rowid FROM pieces WHERE pieces MATCH ? ORDER BY bm25(pieces, 2.0, 1.0) LIMIT ?").all(match, DEPTH).map((r) => r.rowid - 1) : [];
  };
  const byMeaning = async (query) => {
    const [q] = await embed([query]);
    return vectors.map((v, i) => [v.reduce((sum, x, k) => sum + x * q[k], 0), i]).sort((a, b) => b[0] - a[0]).slice(0, DEPTH).map(([, i]) => i);
  };
  return {
    size: chunks.length,
    close: () => db.close(),
    async search(query, { limit = 8, mode = embed ? "both" : "keyword" } = {}) {
      const rankings = [...(mode !== "meaning" ? [[byKeyword(query), 1]] : []), ...(mode !== "keyword" ? [[await byMeaning(query), MEANING_WEIGHT]] : [])];
      const score = new Map();
      for (const [ranking, weight] of rankings) ranking.forEach((i, rank) => score.set(i, (score.get(i) ?? 0) + (weight * pathWeight(chunks[i].path)) / (K + rank + 1)));
      const taken = new Map();
      return [...score].sort((a, b) => b[1] - a[1]).map(([i, s]) => ({ ...chunks[i], score: s }))
        .filter(({ path }) => taken.set(path, (taken.get(path) ?? 0) + 1).get(path) <= PER_FILE).slice(0, limit);
    },
  };
}
