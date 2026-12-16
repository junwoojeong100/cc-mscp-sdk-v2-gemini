// A small concurrency sample: N simulated Claude Code sessions, each with its own
// x-claude-code-session-id, each sending R streaming requests one after another.
// Prints status counts, latency percentiles and, when BRIDGE_PID is set, the bridge's memory.
// It measures this one deployment on this one day; it is not a capacity guarantee.
//
//   LITELLM_KEY=... LOAD_MODEL=<model alias> node load-test.mjs <sessions> <requests-per-session>
//
// LITELLM_KEY is read from the environment only, so it never appears in a process list.
// LITELLM_URL (default http://127.0.0.1:4000), LOAD_INPUT_KB (extra prompt size, default 0)
// and BRIDGE_PID (the bridge's process id, for memory) are optional.
import { execSync } from "node:child_process";
import crypto from "node:crypto";

const [sessionsArg = "5", requestsArg = "2"] = process.argv.slice(2);
const SESSIONS = Number(sessionsArg);
const REQUESTS = Number(requestsArg);
const BASE = (process.env.LITELLM_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
const KEY = process.env.LITELLM_KEY;
const MODEL = process.env.LOAD_MODEL;
const FILLER = "The quick brown fox jumps over the lazy dog. ".repeat(Math.ceil((Number(process.env.LOAD_INPUT_KB || 0) * 1024) / 45));
const BRIDGE_PID = Number(process.env.BRIDGE_PID) || null;

if (!KEY || !MODEL || !(SESSIONS >= 1) || !(REQUESTS >= 1)) {
  console.error("Usage: LITELLM_KEY=... LOAD_MODEL=<alias> node load-test.mjs <sessions> <requests-per-session>");
  process.exit(2);
}

const rssMiB = (pid) => {
  try { return Number(execSync(`ps -o rss= -p ${pid}`, { encoding: "utf8" }).trim()) / 1024; } catch { return 0; }
};
const descendants = (pid) => {
  try {
    return execSync(`pgrep -P ${pid}`, { encoding: "utf8" }).split("\n").filter(Boolean).map(Number)
      .flatMap((child) => [child, ...descendants(child)]);
  } catch { return []; }
};
const memory = () => BRIDGE_PID && {
  bridgeMiB: Math.round(rssMiB(BRIDGE_PID)),
  runtimeMiB: Math.round(descendants(BRIDGE_PID).reduce((sum, pid) => sum + rssMiB(pid), 0)),
};

let peak = memory();
const sampler = setInterval(() => {
  const now = memory();
  if (now && (!peak || now.bridgeMiB + now.runtimeMiB > peak.bridgeMiB + peak.runtimeMiB)) peak = now;
}, 1500);

async function oneRequest(sessionId, label) {
  const started = performance.now();
  let status = 0;
  let firstToken = null;
  let retryAfter = false;
  try {
    const response = await fetch(`${BASE}/v1/messages?beta=true`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${KEY}`,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "x-claude-code-session-id": sessionId,
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 300,
        stream: true,
        messages: [{ role: "user", content: `${FILLER}Request ${label}: write exactly 40 words about the sea.` }],
      }),
    });
    status = response.status;
    retryAfter = response.headers.has("retry-after");
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of response.body) {
      text += decoder.decode(chunk, { stream: true });
      if (firstToken === null && text.includes("content_block_delta")) firstToken = performance.now() - started;
    }
    if (status === 200 && !text.includes("message_stop")) status = -1; // the stream ended without message_stop
  } catch {
    status = -2; // the connection failed or broke
  }
  return { status, retryAfter, total: performance.now() - started, firstToken };
}

const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const seconds = (ms) => (ms == null ? null : Number((ms / 1000).toFixed(1)));

const wallStart = performance.now();
const results = (await Promise.all(Array.from({ length: SESSIONS }, async (_, session) => {
  const sessionId = crypto.randomUUID();
  const own = [];
  for (let index = 0; index < REQUESTS; index += 1) own.push(await oneRequest(sessionId, `${session}-${index}`));
  return own;
}))).flat();
clearInterval(sampler);

const ok = results.filter((result) => result.status === 200);
const firstTokens = ok.map((result) => result.firstToken).filter((value) => value !== null);
console.log(JSON.stringify({
  model: MODEL,
  sessions: SESSIONS,
  requestsPerSession: REQUESTS,
  total: results.length,
  wallSeconds: seconds(performance.now() - wallStart),
  status: results.reduce((counts, result) => ({ ...counts, [result.status]: (counts[result.status] ?? 0) + 1 }), {}),
  http429WithRetryAfter: results.filter((result) => result.status === 429 && result.retryAfter).length,
  firstTokenSeconds: { p50: seconds(percentile(firstTokens, 50)), p95: seconds(percentile(firstTokens, 95)) },
  totalSeconds: { p50: seconds(percentile(ok.map((result) => result.total), 50)), p95: seconds(percentile(ok.map((result) => result.total), 95)), max: seconds(Math.max(...results.map((result) => result.total))) },
  peakMemory: peak,
}, null, 2));
