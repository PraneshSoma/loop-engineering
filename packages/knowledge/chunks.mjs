// Splits a repository's tracked files, at one commit, into pieces small enough to search and quote.
import { git, listFiles, show } from "../ctl-verify/git.mjs";

const SKIP = [
  /(^|\/)(node_modules|vendor|dist|build|coverage)\//, /(^|\/)(package-lock|npm-shrinkwrap)\.json$|(^|\/)(yarn\.lock|pnpm-lock\.yaml)$/,
  /\.(png|jpe?g|gif|ico|svg|pdf|zip|gz|tgz|woff2?|ttf|mp4|wasm|map|min\.js|snap)$/i,
  // Files that usually hold secrets, in case one was committed.
  /(^|\/)(\.env[^/]*|\.npmrc|id_(rsa|ed25519|ecdsa))$/, /\.(pem|key|p12|pfx)$/i,
];
const MAX_FILE = 300_000;
// The model reads about 256 word pieces, so longer pieces would be searched only in part.
const MAX_LINES = 40;
const MAX_CHARS = 1200;

// Markdown splits at headings. Code splits at blank lines before unindented text, which is where
// functions and classes usually start. Small neighbours are joined until a piece is full.
export function split(path, text) {
  const markdown = /\.(md|mdx|markdown)$/i.test(path);
  const lines = text.split("\n");
  const starts = (i) => (markdown ? /^#{1,6}\s/.test(lines[i]) : i > 0 && lines[i - 1].trim() === "" && /^\S/.test(lines[i]));
  const chunks = [];
  let from = 0;
  let size = 0;
  const flush = (to) => {
    const body = lines.slice(from, to).join("\n");
    if (body.trim()) chunks.push({ path, start: from + 1, end: to, text: body.slice(0, MAX_CHARS * 2) });
    from = to;
    size = 0;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const full = i > from && (i - from >= MAX_LINES || size + lines[i].length > MAX_CHARS);
    if (full || (i > from && starts(i) && (markdown || size > MAX_CHARS / 2))) flush(i);
    size += lines[i].length + 1;
  }
  flush(lines.length);
  return chunks;
}

export function readChunks(repo, rev, { exclude = [] } = {}) {
  const size = new Map((git(repo, ["ls-tree", "-r", "-l", rev]) ?? "").split("\n").filter(Boolean).map((line) => {
    const [meta, path] = line.split("\t");
    const [mode, type, , bytes] = meta.split(/\s+/);
    return [path, type === "blob" && mode !== "120000" ? Number(bytes) : Infinity];
  }));
  return listFiles(repo, rev).filter((p) => size.get(p) <= MAX_FILE && !SKIP.some((s) => s.test(p)) && !exclude.some((e) => p.startsWith(e)))
    .flatMap((path) => {
      const text = show(repo, rev, path) ?? "";
      return text.includes("\0") ? [] : split(path, text);
    });
}
