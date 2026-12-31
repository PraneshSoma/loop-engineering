// The install container's only way out: a read-only view of one package registry. It runs in a
// container of its own.
import { createServer } from "node:http";
import { Readable } from "node:stream";

const upstream = process.env.CTL_REGISTRY;

createServer(async (req, res) => {
  const reply = (status) => {
    res.writeHead(status);
    res.end();
  };
  if (req.method !== "GET" && req.method !== "HEAD") return reply(405);
  try {
    const { pathname } = new URL(req.url, "http://registry");
    const headers = { accept: req.headers.accept ?? "*/*" };
    const answer = await fetch(`${upstream}${pathname}`, { method: req.method, headers, redirect: "error" });
    res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/octet-stream" });
    if (answer.body) Readable.fromWeb(answer.body).on("error", () => res.destroy()).pipe(res);
    else res.end();
  } catch (error) {
    process.stderr.write(`registry: ${error.cause?.code ?? error.message}\n`);
    if (res.headersSent) res.destroy();
    else reply(502);
  }
}).listen(8080, () => process.stdout.write("ready\n"));
