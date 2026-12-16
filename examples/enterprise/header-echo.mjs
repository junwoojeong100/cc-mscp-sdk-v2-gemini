// A stand-in for the bridge that records which headers LiteLLM sends to it.
// It never writes a secret: a header that carries one is logged as a label when it equals a
// secret you named below, or as the first 10 hex characters of its SHA-256 when it does not.
//
//   ECHO_BRIDGE_KEY=... ECHO_DEVELOPER_KEY=... node header-echo.mjs
//
// ECHO_PORT (default 4199) and ECHO_LOG (default ./echo.log) are optional. ECHO_BRIDGE_KEY,
// ECHO_DEVELOPER_KEY and ECHO_MASTER_KEY name the secrets to recognize. It listens on 127.0.0.1 unless
// ECHO_HOST names another address (for a LiteLLM that runs in a container; never an all-interfaces address).
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

const PORT = Number(process.env.ECHO_PORT || 4199);
const HOST = process.env.ECHO_HOST || "127.0.0.1";
const LOG = process.env.ECHO_LOG || "./echo.log";
const KNOWN = {
  "bridge-key": process.env.ECHO_BRIDGE_KEY,
  "developer-virtual-key": process.env.ECHO_DEVELOPER_KEY,
  "litellm-master-key": process.env.ECHO_MASTER_KEY,
};
const SECRET_HEADERS = new Set(["authorization", "x-api-key", "api-key", "cookie"]);

function describeSecret(value) {
  const bare = value.replace(/^Bearer\s+/i, "");
  for (const [label, secret] of Object.entries(KNOWN)) {
    if (secret && (bare === secret || value === secret)) return `<== ${label}${/^Bearer/i.test(value) ? " (Bearer)" : ""}`;
  }
  return `<unknown secret sha256:${crypto.createHash("sha256").update(bare).digest("hex").slice(0, 10)}>`;
}

function reply(res, stream, model) {
  const message = { id: "msg_echo", type: "message", role: "assistant", model: model ?? "echo", content: [{ type: "text", text: "echo" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!stream) {
    const body = JSON.stringify(message);
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
  send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "echo" } });
  send("content_block_stop", { type: "content_block_stop", index: 0 });
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    headers[name] = SECRET_HEADERS.has(name) ? describeSecret(String(value)) : String(value).slice(0, 120);
  }
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { /* not JSON */ }
  fs.appendFileSync(LOG, `${JSON.stringify({ ts: new Date().toISOString(), method: req.method, path: req.url, model: body.model ?? null, output_config: body.output_config ?? null, headers })}\n`);

  if (req.url.startsWith("/v1/messages/count_tokens")) {
    const out = JSON.stringify({ input_tokens: 7 });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(out) });
    res.end(out);
    return;
  }
  reply(res, Boolean(body.stream), body.model);
}).listen(PORT, HOST, () => console.log(`header-echo listening on ${HOST}:${PORT}, logging to ${LOG}`));
