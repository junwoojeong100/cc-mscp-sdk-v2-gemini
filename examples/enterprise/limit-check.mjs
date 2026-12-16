// Reads the input limit the bridge applies to each model without paying for it. It sends one request that is far
// bigger than any limit; the bridge refuses it before a model is called, and the refusal names the limit
// ("... (N tokens; limit L)"). Run it on the VM, against the bridge itself (not through LiteLLM):
//
//   BRIDGE_API_KEY=... node limit-check.mjs claude-sonnet-5.5 gpt-6-luna gemini-4-carbon
//
// BRIDGE_API_KEY is read from the environment only. BRIDGE_URL (default http://127.0.0.1:4142) is optional.
// If a model accepts the request anyway, the script aborts it as soon as the answer starts and says so; that one
// request may still be billed, so pass only the models you mean to check.
const BASE = (process.env.BRIDGE_URL || "http://127.0.0.1:4142").replace(/\/+$/, "");
const KEY = process.env.BRIDGE_API_KEY;
const MODELS = process.argv.slice(2);
const PARAGRAPH = "The deployment pipeline validates every configuration change before it reaches production and records who approved it. ";

if (!KEY || MODELS.length === 0) {
  console.error("Usage: BRIDGE_API_KEY=... node limit-check.mjs <copilot model id> [<copilot model id> ...]");
  process.exit(2);
}

// About 8 MB: more than 1.3 million tokens for every model of this guide, whose largest limit is 983,040.
let text = "";
for (let i = 0; text.length < 8_000_000; i += 1) text += `[${i}] ${PARAGRAPH}`;

for (const model of MODELS) {
  const abort = new AbortController();
  try {
    const response = await fetch(`${BASE}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json", "x-claude-code-session-id": `limit-check-${model}-${Date.now()}` },
      body: JSON.stringify({ model, max_tokens: 16, stream: true, messages: [{ role: "user", content: `${text}\n\nReply with one word: OK` }] }),
      signal: abort.signal,
    });
    if (response.ok) {
      abort.abort();
      console.log(`${model}: HTTP ${response.status} - the request was accepted, so the limit is above this size (aborted; it may have been billed once)`);
      continue;
    }
    const body = await response.text();
    let message = body.slice(0, 200);
    try { message = JSON.parse(body).error?.message ?? message; } catch { /* keep the raw text */ }
    const limit = /limit (\d+)\)/.exec(message)?.[1];
    console.log(`${model}: HTTP ${response.status} - ${limit ? `input limit ${Number(limit).toLocaleString("en-US")} tokens` : `no limit in the message: ${message.slice(0, 120)}`}`);
  } catch (error) {
    if (error?.name !== "AbortError") console.log(`${model}: ${String(error?.message ?? error).slice(0, 120)}`);
  }
}
