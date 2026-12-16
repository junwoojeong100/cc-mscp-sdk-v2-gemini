import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveCopilotModel, sdkContextOptionsFor } from "../src/model-map.mjs";

// The customer guide (guide-enterprise.html) is written by hand and filled in from
// verification/enterprise-guide.json. These tests keep it honest: the page is the build's output,
// what it says about the bridge is still true of the source, and the files it prints in full are
// the files that were run.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");
const GUIDE = "guide-enterprise.html";
const evidence = JSON.parse(read("verification/enterprise-guide.json"));
const template = read("guide", "enterprise.template.html");
const built = fs.existsSync(path.join(ROOT, GUIDE));
const skip = built ? false : `${GUIDE} is not built yet: run \`npm run guide:enterprise\``;
const html = built ? read(GUIDE) : "";
const { homepage } = JSON.parse(read("package.json"));

const COMMIT = evidence.environment.sourceCommit;
const git = (args, options = {}) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...options });
const pinnedSource = (file) => {
  const result = git(["show", `${COMMIT}:${file}`]);
  return result.status === 0 ? result.stdout : null;
};
const haveCommit = git(["cat-file", "-e", `${COMMIT}^{commit}`]).status === 0;
const skipPinned = haveCommit ? false : `commit ${COMMIT} is not in this clone (shallow?); fetch the full history to run this check`;

const codeBlocks = () => [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)]
  .map((match) => match[1].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));

test("enterprise guide: the committed page is exactly what the build makes from the template and the evidence file", { skip }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "enterprise-guide-"));
  const file = path.join(out, GUIDE);
  const build = spawnSync(process.execPath, [path.join(ROOT, "scripts/build-enterprise-guide.mjs"), "--out", file], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  assert.ok(fs.readFileSync(file, "utf8") === html, `${GUIDE} is out of date: run npm run guide:enterprise and commit the result`);
  fs.rmSync(out, { recursive: true });
});

test("enterprise guide: one page with nothing left to fill in and nothing loaded from the network", { skip }, () => {
  assert.equal((html.match(/<html\b/g) ?? []).length, 1);
  assert.match(html, /<html lang="ko">/);
  assert.deepEqual(html.match(/\{\{[a-z:-]+\}\}/g) ?? [], [], "an unresolved {{placeholder}} is left");
  assert.ok(!/<script[^>]+\bsrc=/i.test(html));
  assert.ok(!/<link[^>]+rel=["']?stylesheet/i.test(html));
  assert.ok(!/<img[^>]+src=["']https?:/i.test(html));
  assert.ok(!/url\(["']?https?:/i.test(html));
  assert.ok(!/@import/.test(html));
});

test("enterprise guide: element ids are unique and every in-page link points at one", { skip }, () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.filter((id, index) => ids.indexOf(id) !== index)}`);
  for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(anchor), `#${anchor} has no target`);
});

test("enterprise guide: every screen capture is embedded, has alt text, and every capture file is used", { skip }, () => {
  const page = html.replace(/<dialog id="zoom">[\s\S]*?<\/dialog>/, "");
  const images = [...page.matchAll(/<img\b[^>]*>/g)].map((match) => match[0]);
  for (const image of images) {
    assert.match(image, /src="data:image\/png;base64,[A-Za-z0-9+/=]{200,}"/, image.slice(0, 80));
    assert.match(image, /alt="[^"]{10,}"/);
  }
  const used = new Set([...template.matchAll(/\{\{img:([a-z0-9-]+)\}\}/g)].map((match) => match[1]));
  const files = fs.readdirSync(path.join(ROOT, "assets/enterprise/shots")).map((name) => name.replace(/\.png$/, ""));
  assert.deepEqual([...used].sort(), files.sort(), "every capture in assets/enterprise/shots/ is used, and every {{img:…}} has its file");
  assert.equal(images.length, used.size, "each capture appears once");
});

test("enterprise guide: the sections come in the order the customer follows them", { skip }, () => {
  const order = ["summary", "read", "arch", "keys", "single", "scope-code", "models", "prep", "backup", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "security", "change", "capacity", "ops", "trouble", "checklist", "verified", "refs", "appendix"];
  const positions = order.map((id) => html.indexOf(`<section id="${id}">`));
  assert.ok(positions.every((position) => position > 0), `missing section: ${order.filter((id, index) => positions[index] < 0)}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "sections are out of order");
  const toc = html.match(/<nav class="toc"[\s\S]*?<\/nav>/)[0];
  for (const id of order) assert.ok(toc.includes(`href="#${id}"`), `the table of contents lacks #${id}`);
});

test("enterprise guide: versions, date and counts on the page are the ones in the evidence file", { skip }, () => {
  const { environment: env, verifiedOn, checks } = evidence;
  for (const text of [verifiedOn, env.litellm, env.claudeCode, env.copilotSdk, env.copilotRuntime, env.node, env.postgres, env.workstation, env.sourceCommit.slice(0, 7)]) {
    assert.ok(html.includes(text), `the page never says ${text}`);
  }
  const count = (status) => checks.filter((check) => check.status === status).length;
  for (const status of ["tested", "doc", "untested"]) assert.ok(count(status) > 0, `no ${status} check`);
  assert.ok(html.includes(`직접 확인 ${count("tested")}항목`), "the hero badge shows the number of checks run");
  for (const check of checks) {
    assert.ok(["tested", "doc", "untested"].includes(check.status), check.id);
    assert.ok(check.text.trim(), check.id);
    assert.equal(Boolean(check.how), check.status !== "untested", `${check.id}: only a check that was made says how`);
  }
  assert.equal(new Set(checks.map((check) => check.id)).size, checks.length, "duplicate check id");
  assert.match(html, /미검증/);
});

test("enterprise guide: the model table matches the catalog the guide measured", { skip }, () => {
  for (const model of evidence.catalog) {
    assert.ok(html.includes(`<code>${model.id}</code>`), model.id);
    assert.ok(html.includes(model.budgetDefault.toLocaleString("en-US")), `${model.id} default budget`);
    if (model.alias) assert.ok(html.includes(`<code>${model.alias}</code>`), model.alias);
  }
  const table = html.match(/<section id="models">[\s\S]*?<table[^>]*>([\s\S]*?)<\/table>/)[1];
  const columns = (row) => (row.match(/<t[hd]\b/g) ?? []).length;
  const header = table.match(/<thead>([\s\S]*?)<\/thead>/)[1];
  const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) => match[1]).filter((row) => !row.includes("<th>"));
  assert.equal(rows.length, evidence.catalog.length);
  for (const [index, row] of rows.entries()) {
    assert.equal(columns(row), columns(header), `row ${index + 1} has a different number of columns than the header`);
    const model = evidence.catalog[index];
    if (model.runtimeMaxOutput === null) assert.ok(row.includes("미보고"), `${model.id}: the runtime reported no output limit, and the row must say so`);
    else assert.ok(row.includes(`<b>${model.runtimeMaxOutput.toLocaleString("en-US")}</b>`), `${model.id}: the output limit the runtime applied is missing`);
  }
});

const COVERED = Object.freeze({
  "gemini-4-carbon": "ghcp-gemini-4-carbon",
  "gemini-4-hydrogen": "ghcp-gemini-4-hydrogen",
  "gemini-4-neon": "ghcp-gemini-4-neon",
  "claude-sonnet-5.5": "ghcp-claude-sonnet-5.5",
  "claude-haiku-5.5": "ghcp-claude-haiku-5.5",
  "gpt-6.2-sol": "ghcp-gpt-6.2-sol",
  "gpt-6.1-terra": "ghcp-gpt-6.1-terra",
  "gpt-6-luna": "ghcp-gpt-6-luna",
});

test("enterprise guide: it covers exactly the eight models it tested, in every list the customer copies", { skip }, () => {
  assert.deepEqual(Object.fromEntries(evidence.catalog.map((model) => [model.id, model.alias])), COVERED);
  assert.deepEqual(evidence.latency.map((row) => row.alias), Object.values(COVERED), "a latency row for every alias");
  const aliases = Object.values(COVERED);
  const listed = (text) => aliases.every((alias) => text.includes(alias));
  const blocks = codeBlocks();
  for (const [what, marker] of [["the managed settings", '"availableModels"'], ["the header-forwarding list", "forward_client_headers_to_llm_api"], ["the key-generation request", "/key/generate"], ["the end-to-end loop", "x-claude-code-session-id: e2e-"], ["the Claude Code loop", "--output-format json 2>/dev/null"]]) {
    const block = blocks.find((candidate) => candidate.includes(marker));
    assert.ok(block, `no code block for ${what}`);
    assert.ok(listed(block), `${what} does not list all eight aliases`);
  }
  const settings = JSON.parse(blocks.find((block) => block.includes('"availableModels"')));
  assert.deepEqual([...settings.availableModels].sort(), [...aliases].sort());
  assert.deepEqual(settings.modelPicker.options.map((option) => option.model).sort(), [...aliases].sort());
  assert.deepEqual(Object.keys(settings.modelSettings).sort(), aliases.filter((alias) => alias.includes("gemini")).sort(), "only the Gemini aliases get a default effort");
  for (const entry of Object.values(settings.modelSettings)) assert.equal(entry.effortLevel, "low");
  assert.ok(Object.values(settings.env).every((value) => typeof value === "string"), "Claude Code env values are strings");
  for (const family of ["Gemini", "Claude", "GPT"]) {
    assert.ok(evidence.checks.some((check) => check.status === "tested" && check.text.includes(family)), `no tested check names ${family}`);
  }
  assert.ok(evidence.checks.some((check) => check.status === "untested" && /이 8개 외의 모델/.test(check.text)), "the other Copilot models must be listed as untested");
});

test("enterprise guide: the Model Info example uses the limits the bridge applies, not the catalog's", { skip }, () => {
  const example = codeBlocks().find((block) => block.includes('"max_output_tokens"'));
  assert.ok(example, "no Model Info example");
  const info = JSON.parse(example);
  const model = evidence.catalog.find((entry) => entry.id === "claude-sonnet-5.5");
  assert.equal(info.max_input_tokens, model.budgetDefault);
  assert.equal(info.max_output_tokens, model.runtimeMaxOutput);
  assert.notEqual(info.max_output_tokens, model.maxOutput, "the catalog value is not what the runtime applies");
  const gemini = codeBlocks().find((block) => block.includes('"supports_adaptive_thinking"') && !block.includes('"max_output_tokens"'));
  assert.ok(gemini, "no Model Info block for Gemini");
  assert.deepEqual(JSON.parse(gemini), { mode: "chat", supports_reasoning: true, supports_adaptive_thinking: true }, "what LiteLLM needs to pass effort on to the bridge for Gemini");
  const registration = html.match(/<thead><tr><th>Public Model Name \(별칭\)<\/th>[\s\S]*?<\/table>/)[0];
  for (const [id, alias] of Object.entries(COVERED)) {
    const row = registration.match(new RegExp(`<code>${alias.replace(".", "\\.")}</code></th><td><code>${id.replace(".", "\\.")}</code></td><td>([\\s\\S]*?)</td>`));
    assert.ok(row, `${alias} is not registered with ${id}`);
    assert.equal(row[1].includes("Gemini JSON"), id.startsWith("gemini-"), `${id}: only Gemini carries the Model Info`);
  }
});

test("enterprise guide: the Gemini fallback, the 200k context and the dash form it describes are how the bridge behaves", () => {
  const available = ["auto", "claude-sonnet-5.5", "claude-haiku-5.5", "gemini-4-hydrogen", "gemini-4-neon"];
  const resolve = (requested) => resolveCopilotModel({ requested, availableIds: available, preferredModel: "claude-sonnet-5.5" });
  assert.equal(resolve("claude-haiku-5.5"), "claude-haiku-5.5");
  assert.equal(resolve("claude-haiku-5-5"), "claude-haiku-5.5", "the dash form is converted");
  assert.match(resolve("claude-opus-4-5"), /^gemini-4-/, "an unknown Claude name falls back to Gemini 4, silently");
  assert.match(resolve("claude-haiku-5-5-20260101"), /^gemini-4-/, "a dated Claude name falls back to Gemini 4, silently");
  assert.throws(() => resolve("foo-bar"), /unavailable/);
  assert.throws(() => resolve("gpt-9-nonexistent"), /unavailable/, "an unknown GPT name is refused, not replaced");
  assert.throws(() => resolve("gemini-9-nonexistent"), /unavailable/, "an unknown Gemini name is refused, not replaced");

  const claude = { id: "claude-sonnet-5.5", capabilities: { limits: { max_context_window_tokens: 1_000_000, max_prompt_tokens: 936_000, max_output_tokens: 128_000 } } };
  assert.deepEqual(sdkContextOptionsFor(claude), {}, "Claude gets no long-context tier");
  assert.deepEqual(sdkContextOptionsFor({ ...claude, id: "gpt-6.2-sol" }), {}, "GPT gets none either");
  assert.equal(sdkContextOptionsFor({ ...claude, id: "gemini-4-neon" }).contextTier, "long_context", "Gemini does");
});

test("enterprise guide: the environment variables it tells the customer to set exist in the bridge", () => {
  const server = read("src/server.mjs");
  const names = ["BRIDGE_API_KEY", "HOST", "PORT", "GHCP_MODEL", "COPILOT_HOME", "LOG_LEVEL", "ALLOW_NON_LOOPBACK", "MAX_STATES", "STATE_IDLE_TTL_MS", "TURN_IDLE_TIMEOUT_MS", "TURN_MAX_DURATION_MS", "MAX_BODY_BYTES", "BRIDGE_ALLOW_UNAUTHENTICATED", "BRIDGE_TEST_FAULTS", "BRIDGE_VERIFY_OBSERVE"];
  for (const name of names) {
    assert.ok(server.includes(`process.env.${name}`) || server.includes(`"${name}"`), `${name} is not read by src/server.mjs`);
    if (name !== "BRIDGE_ALLOW_UNAUTHENTICATED" && name !== "BRIDGE_TEST_FAULTS") assert.ok(template.includes(name) || name === "BRIDGE_VERIFY_OBSERVE", `the guide no longer mentions ${name}`);
  }
  const events = [...read("src/server.mjs").matchAll(/event: "(bridge\.[a-z_]+)"/g)].map((match) => match[1]);
  const sessionEvents = [...read("src/session-manager.mjs").matchAll(/event: "(bridge\.[a-z_]+)"/g)].map((match) => match[1]);
  for (const event of ["bridge.turn_completed", "bridge.request_failed", "bridge.history_reconciled"]) {
    assert.ok([...events, ...sessionEvents].includes(event), `${event} is not logged by the bridge`);
    assert.ok(template.includes(event), `the guide no longer mentions ${event}`);
  }
});

test("enterprise guide: every link into the source names a real line of the pinned commit", { skip: skipPinned }, () => {
  const expected = {
    "src/model-map.mjs#L16": "FAMILY_MODELS",
    "src/model-map.mjs#L108": "resolveCopilotModel",
    "src/model-map.mjs#L131": "FAMILY_MODELS[family]",
    "src/model-map.mjs#L222": "sdkContextOptionsFor",
    "src/server.mjs#L55": "BRIDGE_API_KEY",
    "src/server.mjs#L57": "BRIDGE_VERIFY_OBSERVE",
    "src/server.mjs#L59": "GHCP_MODEL",
    "src/server.mjs#L96": "ALLOW_NON_LOOPBACK",
    "src/server.mjs#L105": "BRIDGE_API_KEY is required",
    "src/server.mjs#L115": "One JSON object per stderr line",
    "src/server.mjs#L186": "function isAuthenticated",
    "src/server.mjs#L330": "/v1/models",
    "src/server.mjs#L461": "bridge.turn_completed",
    "src/server.mjs#L540": "async function shutdown",
    "src/session-manager.mjs#L162": "function claudeSessionFamily",
    "src/session-manager.mjs#L170": "function createStateIdentity",
    "src/session-manager.mjs#L208": "function contextLimitError",
    "src/session-manager.mjs#L322": "function historiesDiverged",
    "src/session-manager.mjs#L742": "availableTools",
    "src/session-manager.mjs#L765": "Only a session this process evicted",
    "src/session-manager.mjs#L884": "bridge.verify_model_state",
    "src/session-manager.mjs#L1304": "bridge.upstream_empty_response",
    "src/session-manager.mjs#L1659": "Normal eviction keeps",
    "src/upstream-errors.mjs#L19": "RATE_LIMIT_ERROR_TYPES",
    "src/request-policy.mjs#L77": "IGNORED_FIELDS",
    "src/anthropic.mjs#L27": "extractReasoningEffort",
    "src/copilot-client.mjs#L24": "mode:",
  };
  const links = [...template.matchAll(/\{\{src-url\}\}\/([A-Za-z0-9_./-]+?)(#L(\d+))?"/g)];
  assert.ok(links.length > 20);
  for (const [, file, anchor, line] of links) {
    const source = pinnedSource(file);
    assert.ok(source !== null, `${file} does not exist at ${COMMIT}`);
    if (!anchor) continue;
    const key = `${file}${anchor}`;
    assert.ok(key in expected, `${key}: say what that line must contain`);
    const lines = source.split("\n");
    assert.ok(Number(line) <= lines.length, `${key} is past the end of the file`);
    assert.ok(lines.slice(Number(line) - 1, Number(line) + 4).join("\n").includes(expected[key]), `${key} no longer shows "${expected[key]}"`);
  }
});

test("enterprise guide: the reference patch applies to the pinned commit, passes its own tests and does what the guide says", { skip: skipPinned }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enterprise-patch-"));
  for (const file of ["src/model-map.mjs", "test/model-map.test.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), pinnedSource(file));
  }
  const patch = path.join(ROOT, "examples/enterprise/model-ids.patch");
  const check = spawnSync("git", ["apply", "--check", patch], { cwd: dir, encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(spawnSync("git", ["apply", patch], { cwd: dir, encoding: "utf8" }).status, 0);

  // The patch changes the bridge's own tests; they have to pass on the patched copy, and the guide quotes how many there are.
  const nested = { ...process.env };
  delete nested.NODE_TEST_CONTEXT;
  const unit = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "test/model-map.test.mjs"], { cwd: dir, encoding: "utf8", env: nested });
  assert.equal(unit.status, 0, unit.stdout + unit.stderr);
  const count = Number(/# tests (\d+)/.exec(unit.stdout)[1]);
  assert.ok(template.includes(`model-map 단위 테스트 ${count}개`), `the guide must say the patched copy passes ${count} model-map unit tests`);

  const patched = await import(`${pathToFileURL(path.join(dir, "src/model-map.mjs")).href}?patched`);
  const available = ["auto", "claude-sonnet-5.5", "gemini-4-hydrogen", "gemini-4-neon"];
  const resolve = (requested) => patched.resolveCopilotModel({ requested, availableIds: available, preferredModel: "claude-sonnet-5.5" });
  const before = process.env.GHCP_FAMILY_FALLBACK;
  try {
    delete process.env.GHCP_FAMILY_FALLBACK;
    assert.match(resolve("claude-opus-4-5"), /^gemini-4-/, "without the variable the behaviour is unchanged");
    process.env.GHCP_FAMILY_FALLBACK = "off";
    assert.throws(() => resolve("claude-opus-4-5"), patched.ModelUnavailableError);
    assert.equal(resolve("claude-sonnet-5.5"), "claude-sonnet-5.5", "a catalog ID still works");
  } finally {
    if (before === undefined) delete process.env.GHCP_FAMILY_FALLBACK; else process.env.GHCP_FAMILY_FALLBACK = before;
  }
  // Every Claude and GPT model of the guide asks for the long-context tier, as the Gemini models already do.
  const catalogLimits = (model) => ({ id: model.id, capabilities: { limits: { max_context_window_tokens: model.contextWindow, max_prompt_tokens: model.maxPrompt, max_output_tokens: model.maxOutput } } });
  for (const model of evidence.catalog) {
    assert.equal(patched.sdkContextOptionsFor(catalogLimits(model)).contextTier, "long_context", `${model.id} asks for the long-context tier`);
  }
  assert.deepEqual(patched.sdkContextOptionsFor({ id: "claude-haiku-4.5", capabilities: { limits: { max_context_window_tokens: 200_000 } } }), {}, "a 200k model stays on the default tier");
  fs.rmSync(dir, { recursive: true });
});

test("enterprise guide: the compaction windows it recommends sit below the limits it measured", { skip }, () => {
  // Claude Code compacts about 33,000 tokens below the window; a conversation the bridge keeps is refused at 80% of its limit.
  const COMPACTS_BELOW = 33_000;
  const REFUSED_AT = 0.8;
  const windowIn = (block) => Number(JSON.parse(block).env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  const original = windowIn(codeBlocks().find((block) => block.includes('"availableModels"')));
  assert.ok(original - COMPACTS_BELOW < REFUSED_AT * Math.min(...evidence.catalog.map((model) => model.budgetDefault)), "the original bridge's window leaves room below its lowest limit");
  assert.ok(template.includes("<code>400000</code>") && template.includes("<code>300000</code>"), "the guide names both windows for the patched bridge");
  const patchedLimits = evidence.catalog.map((model) => model.budgetLongContext ?? model.budgetDefault);
  assert.ok(400_000 - COMPACTS_BELOW < REFUSED_AT * Math.min(...patchedLimits), "the patched bridge's window leaves room below its lowest limit");
  assert.ok(300_000 - COMPACTS_BELOW < 272_000, "the 300000 window keeps GPT requests under the 272K price tier");
  assert.ok(400_000 - COMPACTS_BELOW > 272_000, "the 400000 window lets GPT requests cross the 272K price tier, which the guide says");
  assert.equal(original, 180_000);
  for (const model of evidence.catalog.filter((entry) => entry.id.startsWith("gpt-") || entry.id.startsWith("claude-"))) {
    assert.ok(model.budgetLongContext >= 872_000, `${model.id}: the patch raises the limit to at least 872,000`);
  }
});

test("enterprise guide: the limit check reads the limit from the refusal and never prints the key", async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const { model } = JSON.parse(body);
      requests.push({ model, bytes: body.length, key: req.headers["x-api-key"] });
      if (model === "accepts-everything") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
        return;
      }
      const limit = model === "small" ? 200000 : 872000;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: `Execution failed: Request exceeds the model's prompt budget after reserving output (2406107 tokens; limit ${limit}). Reduce context or compact before continuing.` } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const secret = "limit-check-secret-value-123456";
  try {
    // The fake bridge lives in this process, so the script has to run beside it (spawnSync would block the server).
    const run = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, "examples/enterprise/limit-check.mjs"), "small", "large", "accepts-everything", "limit-less"], {
        env: { ...process.env, BRIDGE_URL: `http://127.0.0.1:${port}`, BRIDGE_API_KEY: secret }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split("\n");
    assert.match(lines[0], /^small: HTTP 500 - input limit 200,000 tokens$/);
    assert.match(lines[1], /^large: HTTP 500 - input limit 872,000 tokens$/);
    assert.match(lines[2], /^accepts-everything: HTTP 200 - the request was accepted/);
    assert.ok(!run.stdout.includes(secret) && !run.stderr.includes(secret), "the key was printed");
    assert.ok(requests.every((entry) => entry.key === secret && entry.bytes > 7_000_000), "every request carries the key and is far bigger than any limit");

    const usage = spawnSync(process.execPath, [path.join(ROOT, "examples/enterprise/limit-check.mjs")], { env: { ...process.env, BRIDGE_API_KEY: "" }, encoding: "utf8" });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /Usage/);
  } finally {
    server.close();
  }
});

test("enterprise guide: the appendix prints the files that were run, and nothing else is in them", { skip }, () => {
  const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  for (const file of ["auth-check.mjs", "header-echo.mjs", "limit-check.mjs", "load-test.mjs", "model-ids.patch"]) {
    const text = read("examples/enterprise", file).replace(/\n$/, "");
    assert.ok(html.includes(`<pre><code>${escape(text)}</code></pre>`), `the appendix does not print examples/enterprise/${file}`);
    assert.ok(!/\bsk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_/.test(text), `${file} holds something that looks like a secret`);
  }
  for (const file of ["auth-check.mjs", "header-echo.mjs", "limit-check.mjs", "load-test.mjs"]) {
    assert.equal(spawnSync(process.execPath, ["--check", path.join(ROOT, "examples/enterprise", file)], { encoding: "utf8" }).status, 0, `${file} does not parse`);
  }
});

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(port, options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", ...options }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("enterprise guide: the header echo server records what LiteLLM sends and never a secret", async () => {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "header-echo-"));
  const log = path.join(dir, "echo.log");
  const secrets = { bridge: "bridge-secret-value-1234567890", developer: "developer-secret-value-0987654321", stranger: "someone-elses-secret-value-5555" };
  const child = spawn(process.execPath, [path.join(ROOT, "examples/enterprise/header-echo.mjs")], {
    env: { ...process.env, ECHO_PORT: String(port), ECHO_LOG: log, ECHO_BRIDGE_KEY: secrets.bridge, ECHO_DEVELOPER_KEY: secrets.developer },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("listening")) resolve(); });
    });
    const body = JSON.stringify({ model: "claude-haiku-5.5", max_tokens: 8, messages: [{ role: "user", content: "hi" }] });
    const headers = { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-claude-code-session-id": "session-1", "x-claude-code-agent-id": "agent-1" };
    const answer = await request(port, { path: "/v1/messages", headers: { ...headers, "x-api-key": secrets.bridge } }, body);
    assert.equal(answer.status, 200);
    assert.equal(JSON.parse(answer.body).type, "message");
    await request(port, { path: "/v1/messages", headers: { ...headers, authorization: `Bearer ${secrets.developer}` } }, body);
    await request(port, { path: "/v1/messages", headers: { ...headers, "x-api-key": secrets.stranger } }, body);
    const counted = await request(port, { path: "/v1/messages/count_tokens", headers }, body);
    assert.equal(JSON.parse(counted.body).input_tokens, 7);

    const text = fs.readFileSync(log, "utf8");
    for (const secret of Object.values(secrets)) assert.ok(!text.includes(secret), "a secret reached the log");
    const lines = text.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, 4);
    assert.equal(lines[0].headers["x-api-key"], "<== bridge-key");
    assert.equal(lines[0].headers["x-claude-code-session-id"], "session-1");
    assert.equal(lines[1].headers.authorization, "<== developer-virtual-key (Bearer)");
    assert.match(lines[2].headers["x-api-key"], /^<unknown secret sha256:[0-9a-f]{10}>$/);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("enterprise guide: the load test sends one session id per simulated session and reports what it saw", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, session: req.headers["x-claude-code-session-id"], auth: req.headers.authorization });
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta"}\n\n');
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const env = { ...process.env, LITELLM_URL: `http://127.0.0.1:${port}`, LITELLM_KEY: "test-key-not-real", LOAD_MODEL: "ghcp-test", LOAD_INPUT_KB: "1" };
  try {
    const run = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, "examples/enterprise/load-test.mjs"), "3", "2"], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.on("close", (code) => resolve({ code, stdout }));
    });
    assert.equal(run.code, 0);
    const summary = JSON.parse(run.stdout);
    assert.deepEqual(summary.status, { 200: 6 });
    assert.equal(summary.total, 6);
    assert.equal(summary.sessions, 3);
    assert.equal(seen.length, 6);
    assert.equal(new Set(seen.map((entry) => entry.session)).size, 3, "three sessions, three ids");
    assert.ok(seen.every((entry) => entry.auth === "Bearer test-key-not-real" && entry.path === "/v1/messages?beta=true"));
    assert.ok(summary.totalSeconds.p95 >= 0 && summary.firstTokenSeconds.p50 >= 0);
    assert.equal(summary.peakMemory, null, "memory is only measured when BRIDGE_PID is given");

    const usage = spawnSync(process.execPath, [path.join(ROOT, "examples/enterprise/load-test.mjs"), "2", "2"], { env: { ...process.env, LITELLM_KEY: "", LOAD_MODEL: "" }, encoding: "utf8" });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /Usage/);
  } finally {
    server.close();
  }
});

test("enterprise guide: no command overwrites a production file, restarts LiteLLM, opens the bridge to the network or carries a credential", { skip }, () => {
  const blocks = codeBlocks();
  assert.ok(blocks.length > 30, `only ${blocks.length} code blocks`);
  const forbidden = [
    [/\brm\s+-[a-zA-Z]*[rR]/, "a recursive delete"],
    [/\bsystemctl\s+(restart|stop|reload|disable|kill)\s+(?!copilot-bridge\b)\S+/, "a service other than copilot-bridge is restarted or stopped"],
    [/\bdocker\s+(compose\s+)?(down|restart|rm|stop|kill)\b/, "a container is stopped or removed"],
    [/\bBRIDGE_ALLOW_UNAUTHENTICATED\b/, "the bridge is opened without a key"],
    [/>\s*\/(etc|opt|var)\//, "a file is overwritten by a redirect"],
    [/\bsed\s+-i\b/, "a file is edited in place"],
    [/\bcurl\b[^\n]*\s(-k|--insecure)\b/, "TLS verification is switched off"],
    [/\bchmod\s+(-R\s+)?[0-7][0-7][2367]\b/, "a world-writable mode"],
    [/\|\s*(sudo\s+)?(ba|z)?sh\b/, "a download is piped into a shell"],
    [/\bsk-[A-Za-z0-9]{8,}|\bgh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}/, "something that looks like a real credential"],
    [/\bread\s+-[a-zA-Z]*[sp]\b/, "a bash-only read option (-s, -p): the variable stays empty in zsh"],
    [/\bexport\s+LITELLM_MASTER_KEY\b/, "the master key is exported to every child process"],
    [/-H\s+"[^"\n]*\$\{?LITELLM_MASTER_KEY/, "the master key is a command-line argument that ps shows"],
    [/^Restart=on-failure\s*$/m, "a unit that does not restart a bridge that exits cleanly on SIGTERM"],
  ];
  for (const block of blocks) {
    for (const [pattern, meaning] of forbidden) assert.ok(!pattern.test(block), `${meaning}: ${block.split("\n").find((line) => pattern.test(line))}`);
    if (block.includes("0.0.0.0")) assert.ok(/FROM node/.test(block) && block.includes("ALLOW_NON_LOOPBACK=1"), "0.0.0.0 appears outside the container image, or without ALLOW_NON_LOOPBACK");
  }
  const joined = blocks.join("\n");
  assert.ok(/test ! -e \/etc\/copilot-bridge\/bridge\.env/.test(joined), "the environment file is only created when it does not exist");
  assert.ok(/cp -p -n /.test(joined), "backups never overwrite an existing file");
});

test("enterprise guide: the unit restarts a bridge that exits cleanly, and the container image can write where it runs", { skip }, () => {
  const blocks = codeBlocks();
  const unit = blocks.find((block) => block.includes("[Service]"));
  assert.match(unit, /^Restart=always$/m);
  const shutdown = read("src/server.mjs").match(/async function shutdown\(\) \{[\s\S]*?\n\}/)[0];
  assert.match(shutdown, /process\.exit\(0\)/, "the bridge exits 0 after SIGTERM, which Restart=on-failure would not restart");
  assert.match(read("src/server.mjs"), /process\.on\("SIGTERM", shutdown\)/);

  const image = blocks.find((block) => /^FROM node/m.test(block));
  const lines = image.split("\n");
  const install = lines.findIndex((line) => /^RUN install -d -o node -g node \/app \/home\/node\/copilot-home$/.test(line));
  assert.ok(install >= 0, "the image creates /app and the Copilot home owned by the node user");
  assert.ok(install < lines.findIndex((line) => /^USER node$/.test(line)), "the directories are created before the user changes");
  assert.ok(install < lines.findIndex((line) => /^WORKDIR /.test(line)), "WORKDIR would otherwise create /app owned by root");
  assert.ok(!/mkdir/.test(image), "mkdir after USER node cannot create a directory under a root-owned path");
});

test("enterprise guide: what it says about LiteLLM was observed, not assumed", { skip }, () => {
  const text = html.replace(/<[^>]+>/g, " ");
  assert.ok(!/Playground/.test(text), "the Playground was never exercised");
  assert.ok(!/버전과 무관/.test(text), "count_tokens depends on the LiteLLM version and the environment");
  for (const match of text.matchAll(/x-ratelimit/g)) assert.match(text.slice(match.index, match.index + 80), /없/, "LiteLLM 1.113.0 sent no x-ratelimit headers");
  for (const header of ["retry-after: 60", "rate_limit_type", "rate_limited_by", "reset_at"]) assert.ok(text.includes(header), header);
  assert.ok(text.includes("SETTINGS") && text.includes("Admin Settings"), "the path to Admin Settings is the one the screen shows");
  assert.ok(!/state_split[^.]{0,80}실제 Claude Code 실행에서 관찰/.test(text), "bridge.state_split was only seen with curl, not in a Claude Code run");
  const first = text.indexOf("① 새 키 생성");
  const rotation = text.slice(first, text.indexOf("Copilot 서비스 계정 토큰", first));
  assert.ok(rotation.indexOf("브리지에 새 키로 직접 호출") > 0 && rotation.indexOf("브리지에 새 키로 직접 호출") < rotation.indexOf("Resume"), "a paused model answers 403, so the new key is checked on the bridge before Resume");
});

test("enterprise guide: what the customer copies and what they fill in are marked the same way everywhere", { skip }, () => {
  for (const [, inner] of html.matchAll(/<span class="fill">([\s\S]*?)<\/span>/g)) assert.match(inner, /^&lt;[^<>]+&gt;$/, `a value to fill in must read <…>: ${inner}`);
  assert.ok(!/<span class="fill"><\/span>/.test(html));
});

test("enterprise guide: it states what it did not do, and does not claim to settle the contract questions", { skip }, () => {
  const text = html.replace(/<[^>]+>/g, " ");
  for (const phrase of ["허용 여부를 판단하지", "미검증", "마스터 키는 개발자에게", "서면 답변을 받기 전에는", "처리 용량도 보증하지 않습니다", "LiteLLM 업그레이드는 이 가이드의 범위가 아닙니다"]) {
    assert.ok(text.includes(phrase) || template.includes(phrase), `the guide no longer says "${phrase}"`);
  }
  assert.ok(!/문제없습니다|보증합니다|허용되는 구성입니다|허용되는 방식입니다|문제가 없습니다/.test(text), "the guide must not assert permission or a guarantee");
  assert.ok(html.includes(`href="${homepage}guide-litellm.html"`) && html.includes(`href="${homepage}guide.html"`), "the earlier guides are reached through the Pages address");
});
