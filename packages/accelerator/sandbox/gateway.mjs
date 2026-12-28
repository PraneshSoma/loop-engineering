// The agent's only way out of its container. It runs in a container of its own, holds the
// credential so the agent never does, and passes on model calls and nothing else.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { redact } from "../../../tools/telemetry/receive.mjs";

const SOURCES = new Set(["base64", "text", "content"]);

// Some model features make the provider fetch an address, which would carry data out.
// Returns why a request is refused, or undefined.
export function refuse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "not a JSON object";
  for (const key of ["mcp_servers", "container"]) if (body[key] !== undefined) return `${key} isn't allowed`;
  if (body.tools !== undefined && !Array.isArray(body.tools)) return "tools must be a list";
  for (const tool of body.tools ?? []) if ((tool?.type ?? "custom") !== "custom") return `the server tool ${tool.type} isn't allowed`;
  const blocks = (content) => {
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.source !== undefined && !SOURCES.has(block.source?.type)) return `a ${block.source?.type} source isn't allowed`;
      const inner = blocks(block?.content) ?? blocks(block?.source?.content);
      if (inner) return inner;
    }
    return undefined;
  };
  for (const content of [body.system, ...(Array.isArray(body.messages) ? body.messages : []).map((m) => m?.content)]) {
    const reason = blocks(content);
    if (reason) return reason;
  }
  return undefined;
}

const MODEL_PATHS = new Set(["/v1/messages", "/v1/messages/count_tokens"]);
const read = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
};

export function startGateway({ port, upstream, kind, credential, usage, calls }) {
  const server = createServer(async (req, res) => {
    const reply = (status, message) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(status === 200 ? {} : { type: "error", error: { type: "invalid_request_error", message: `ctl gateway: ${message}` } }));
    };
    try {
      const { pathname } = new URL(req.url, "http://gateway");
      if (req.method === "POST" && pathname === "/v1/logs") {
        const body = await read(req);
        if (!Array.isArray(body?.resourceLogs)) return reply(400, "not a log export");
        appendFileSync(usage, `${JSON.stringify(redact(body))}\n`);
        return reply(200);
      }
      if (req.method !== "POST" || !MODEL_PATHS.has(pathname)) return reply(404, "only model calls are allowed");
      const body = await read(req);
      const reason = refuse(body);
      if (reason) return reply(403, reason);
      const headers = { "content-type": "application/json" };
      for (const [name, value] of Object.entries(req.headers)) if (/^(anthropic-(version|beta)|accept|user-agent|x-app)$/.test(name)) headers[name] = value;
      if (kind === "api_key") headers["x-api-key"] = credential;
      else headers.authorization = `Bearer ${credential}`;
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      // Sent as we parsed it, so what was checked is what goes out.
      const answer = await fetch(`${upstream}${pathname}?beta=true`, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal, redirect: "error" });
      if (answer.ok && pathname === "/v1/messages") appendFileSync(calls, `${JSON.stringify({ at: new Date().toISOString(), model: String(body.model) })}\n`);
      const pass = ["content-type", "retry-after", "request-id"].filter((n) => answer.headers.has(n)).map((n) => [n, answer.headers.get(n)]);
      res.writeHead(answer.status, Object.fromEntries(pass));
      Readable.fromWeb(answer.body).on("error", () => res.destroy()).pipe(res);
    } catch (error) {
      process.stderr.write(`gateway: ${error.message} ${error.cause?.message ?? ""}\n`);
      if (res.headersSent) res.destroy();
      else reply(502, "the request failed");
    }
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, () => done(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { CTL_UPSTREAM: upstream, CTL_CREDENTIAL_KIND: kind, CTL_CREDENTIAL: credential } = process.env;
  await startGateway({ port: 8080, upstream, kind, credential, usage: "/out/usage.jsonl", calls: "/out/calls.jsonl" });
  process.stdout.write("ready\n");
}
