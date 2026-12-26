#!/usr/bin/env node
// Minimal local OTLP/HTTP JSON receiver, for when the OpenTelemetry Collector isn't installed.
// Listens on 127.0.0.1 only and appends one JSON line per export.
//
//   node tools/telemetry/receive.mjs <out.jsonl> [port, default 4318]
//
// Account identifiers (user, organization, session) are dropped before anything is written.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PRIVATE = /(^|\.)(user|organization|session)\./;

export function redact(value) {
  if (Array.isArray(value)) return value.filter((v) => !(typeof v?.key === "string" && PRIVATE.test(v.key))).map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  return value;
}

export function startReceiver(out, port = 4318) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const body = Buffer.concat(chunks);
        const text = req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
        appendFileSync(out, `${JSON.stringify(redact(JSON.parse(text)))}\n`);
        res.setHeader("content-type", "application/json");
        res.end("{}");
      } catch (error) {
        process.stderr.write(`receive: ${error.message}\n`);
        res.statusCode = 400;
        res.end();
      }
    });
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => done(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, port] = process.argv.slice(2);
  if (!out) {
    process.stderr.write("usage: receive.mjs <out.jsonl> [port]\n");
    process.exitCode = 1;
  } else await startReceiver(out, port ? Number(port) : undefined);
}
