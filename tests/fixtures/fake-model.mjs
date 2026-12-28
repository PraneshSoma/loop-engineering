// Stands in for the model API: asks for one shell command, then finishes. Writes what it was sent to stdout.
import { createServer } from "node:http";
const command = process.env.COMMAND;
createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks));
  process.stdout.write(`${JSON.stringify({ url: req.url, auth: req.headers.authorization, key: req.headers["x-api-key"] })}\n`);
  const done = JSON.stringify(body.messages).includes('"tool_result"');
  const block = done ? { type: "text", text: "" } : { type: "tool_use", id: "toolu_1", name: "Bash", input: {} };
  const delta = done ? { type: "text_delta", text: "Done." } : { type: "input_json_delta", partial_json: JSON.stringify({ command, description: "work" }) };
  const events = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: done ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 100 } },
    { type: "message_stop" },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
}).listen(9000);
