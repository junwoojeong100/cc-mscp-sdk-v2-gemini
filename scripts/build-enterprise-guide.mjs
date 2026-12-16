#!/usr/bin/env node
// Builds guide-enterprise.html: the customer installation and operations guide for running Claude
// Code against the Gemini 4, Claude and GPT models that GitHub Copilot serves, through a LiteLLM
// gateway the customer already operates.
//
// The page's text is written by hand in guide/enterprise.template.html. This script fills in what
// must not be typed by hand twice: the screen captures (embedded), the versions and the date it
// was verified on, the model table, the latency tables, the load sample and the table of what was
// and was not tested (all from verification/enterprise-guide.json), and the addresses taken from
// package.json.
//
//   node scripts/build-enterprise-guide.mjs              writes guide-enterprise.html
//   node scripts/build-enterprise-guide.mjs --out <file>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = "guide/enterprise.template.html";
const EVIDENCE = "verification/enterprise-guide.json";
const SHOTS = "assets/enterprise/shots";
const OUTPUT = "guide-enterprise.html";

const outFlag = process.argv.indexOf("--out");
const outFile = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(ROOT, OUTPUT);

const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");
const evidence = JSON.parse(read(EVIDENCE));
const packageJson = JSON.parse(read("package.json"));

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Text in the evidence file is plain; `code` spans become <code>.
const inline = (text) => esc(text).replace(/`([^`]+)`/g, "<code>$1</code>");
const number = (value) => (Number.isFinite(value) ? value.toLocaleString("en-US") : "-");

const STATUSES = Object.freeze({
  tested: { badge: "직접 확인", css: "ok" },
  doc: { badge: "공식 문서", css: "tip" },
  untested: { badge: "미검증", css: "bad" },
});

function validateEvidence() {
  const ids = new Set();
  for (const check of evidence.checks) {
    if (ids.has(check.id)) throw new Error(`${EVIDENCE}: duplicate check id ${check.id}`);
    ids.add(check.id);
    if (!STATUSES[check.status]) throw new Error(`${EVIDENCE}: check ${check.id} has status ${check.status}`);
    if (!check.text) throw new Error(`${EVIDENCE}: check ${check.id} has no text`);
    if (check.status !== "untested" && !check.how) throw new Error(`${EVIDENCE}: check ${check.id} is ${check.status} but says nothing about how it was checked`);
    if (check.status === "untested" && check.how) throw new Error(`${EVIDENCE}: check ${check.id} is untested, so it cannot say how it was checked`);
  }
  for (const status of Object.keys(STATUSES)) {
    if (!evidence.checks.some((check) => check.status === status)) throw new Error(`${EVIDENCE}: no check is ${status}`);
  }
  for (const model of evidence.catalog) {
    for (const field of ["contextWindow", "maxPrompt", "maxOutput", "budgetDefault"]) {
      if (!Number.isFinite(model[field])) throw new Error(`${EVIDENCE}: catalog entry ${model.id} has no number for ${field}`);
    }
    // The runtime reports no output limit for some models and the patch does not reach every model: null says so.
    for (const field of ["runtimeMaxOutput", "budgetLongContext"]) {
      if (model[field] !== null && !Number.isFinite(model[field])) throw new Error(`${EVIDENCE}: catalog entry ${model.id} needs a number or null for ${field}`);
    }
  }
  const aliases = new Set(evidence.catalog.map((model) => model.alias));
  for (const row of evidence.latency) {
    if (!aliases.has(row.alias)) throw new Error(`${EVIDENCE}: latency row ${row.alias} is not a catalog alias`);
    for (const mode of ["none", "low", "high"]) {
      const sample = row[mode];
      if (sample === null) continue;
      if (!Array.isArray(sample?.first) || sample.first.length !== 2 || !Number.isFinite(sample.total)) throw new Error(`${EVIDENCE}: latency row ${row.alias} has a malformed ${mode} sample`);
    }
  }
  for (const row of evidence.effortLatency) {
    if (!aliases.has(row.alias)) throw new Error(`${EVIDENCE}: effort latency row ${row.alias} is not a catalog alias`);
  }
  // One measured session per model, in the order of the catalog, so the cost table cannot drop a model.
  if (evidence.sessionCost.map((row) => row.id).join() !== evidence.catalog.map((model) => model.id).join()) {
    throw new Error(`${EVIDENCE}: sessionCost needs one row per catalog model, in the catalog's order`);
  }
  for (const row of evidence.sessionCost) {
    for (const field of ["inputTokens", "cacheReadTokens", "compactions", "credits"]) {
      if (!Number.isFinite(row[field]) || row[field] < 0) throw new Error(`${EVIDENCE}: sessionCost ${row.id} has no number for ${field}`);
    }
    if (row.cacheReadTokens > row.inputTokens) throw new Error(`${EVIDENCE}: sessionCost ${row.id} reads more cache than it sent`);
  }
}

function dataUri(file) {
  return `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
}

function checkTable(status) {
  const rows = evidence.checks.filter((check) => check.status === status).map((check) => {
    const how = check.how ? `<small>${inline(check.how)}</small>` : "";
    return `<tr><th scope="row">${esc(check.area)}</th><td>${inline(check.text)}${how ? `<br>${how}` : ""}</td></tr>`;
  });
  return `<div class="tablewrap"><table class="scope ${STATUSES[status].css}"><thead><tr><th>영역</th><th>${STATUSES[status].badge}</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function catalogRows() {
  return evidence.catalog.map((model) => {
    const note = model.note ? `<span class="tag warn">${esc(model.note)}</span>` : "";
    const efforts = model.efforts.length ? model.efforts.map((effort) => `<span class="chip${effort === "xhigh" || effort === "max" ? " hot" : ""}">${effort}</span>`).join("") : "-";
    const patched = model.budgetLongContext == null ? "-" : number(model.budgetLongContext);
    const tier = model.budgetTier ? `<br><small>${esc(model.budgetTier)}</small>` : "";
    const runtimeOutput = model.runtimeMaxOutput == null ? "<small>미보고</small>" : `<b>${number(model.runtimeMaxOutput)}</b>`;
    return `<tr><th scope="row"><code>${esc(model.id)}</code>${note}</th>`
      + `<td class="num">${number(model.contextWindow)}</td>`
      + `<td class="num">${number(model.maxPrompt)}</td>`
      + `<td class="num">${number(model.maxOutput)}</td>`
      + `<td style="min-width:9.5em">${efforts}</td>`
      + `<td class="num"><b>${number(model.budgetDefault)}</b>${tier}</td>`
      + `<td class="num">${runtimeOutput}</td>`
      + `<td class="num">${patched}</td>`
      + `<td>${model.alias ? `<code>${esc(model.alias)}</code>` : "-"}</td></tr>`;
  }).join("");
}

const range = ([low, high]) => (low === high ? `${low}` : `${low}–${high}`);

function latencyRows() {
  return evidence.latency.map((row) => {
    const cells = (sample) => (sample ? `<td class="num">${range(sample.first)}</td><td class="num">${sample.total}</td>` : '<td class="num">-</td><td class="num">-</td>');
    return `<tr><th scope="row"><code>${esc(row.alias)}</code></th>`
      + `${cells(row.none)}<td class="num">${row.none.deltas}</td>${cells(row.low)}${cells(row.high)}</tr>`;
  }).join("");
}

function effortLatencyRows() {
  const list = (values) => (values.length ? values.map((value) => value.toFixed(1)).join(" · ") : "-");
  return evidence.effortLatency.map((row) => `<tr><th scope="row"><code>${esc(row.alias)}</code></th>`
    + `<td class="num">${list(row.high)}</td><td class="num">${list(row.medium)}</td><td class="num">${list(row.low)}</td></tr>`).join("");
}

function sessionCostRows() {
  return evidence.sessionCost.map((row) => `<tr><th scope="row"><code>${esc(row.id)}</code></th>`
    + `<td class="num">${number(row.inputTokens)}</td>`
    + `<td class="num">${Math.round((row.cacheReadTokens / row.inputTokens) * 100)}%</td>`
    + `<td class="num">${row.compactions}</td>`
    + `<td class="num">${row.credits.toFixed(2)}</td>`
    + `<td class="num"><b>$${(row.credits / 100).toFixed(2)}</b></td></tr>`).join("");
}

function loadRows() {
  return evidence.load.map((row) => `<tr><th scope="row">${row.sessions}</th>`
    + `<td class="num">${row.requests}</td>`
    + `<td class="num ok">${row.ok}/${row.requests}</td>`
    + `<td class="num">${row.p50.toFixed(1)} / ${row.p95.toFixed(1)} / ${row.max.toFixed(1)}</td>`
    + `<td class="num">${row.wallSeconds.toFixed(1)}</td>`
    + `<td class="num">${row.bridgeMiB} + ${row.runtimeMiB}</td></tr>`).join("");
}

function counts() {
  return Object.fromEntries(Object.keys(STATUSES).map((status) => [status, evidence.checks.filter((check) => check.status === status).length]));
}

function checksSummary() {
  const total = counts();
  return `<div class="stat ok"><b>${total.tested}</b><span>직접 확인한 항목</span></div>`
    + `<div class="stat"><b>${total.doc}</b><span>공식 문서로 확인한 항목</span></div>`
    + `<div class="stat bad"><b>${total.untested}</b><span>확인하지 못한 항목</span></div>`
    + `<div class="stat"><b>${esc(evidence.verifiedOn)}</b><span>검증일</span></div>`;
}

const repository = typeof packageJson.repository === "string" ? packageJson.repository : packageJson.repository?.url;
if (!repository) throw new Error("package.json has no repository.url, the address the guide links to");
const repoUrl = repository.replace(/^git\+/, "");
const repoWeb = repoUrl.replace(/\.git$/, "");
if (!packageJson.homepage) throw new Error("package.json has no homepage, the GitHub Pages address the guides link to");
const pagesUrl = packageJson.homepage.endsWith("/") ? packageJson.homepage : `${packageJson.homepage}/`;
const environment = evidence.environment;

// Files the guide prints in full. The tests run or apply these same files, so what a customer copies from
// the page is what was tried.
const CODE_FILES = Object.freeze({
  "auth-check": "examples/enterprise/auth-check.mjs",
  "header-echo": "examples/enterprise/header-echo.mjs",
  "limit-check": "examples/enterprise/limit-check.mjs",
  "load-test": "examples/enterprise/load-test.mjs",
  "model-ids-patch": "examples/enterprise/model-ids.patch",
});

const replacements = {
  "verify-date": () => evidence.verifiedOn,
  "claude-version": () => environment.claudeCode,
  "litellm-version": () => environment.litellm,
  "litellm-latest": () => environment.litellmLatestOnPypi,
  "sdk-package": () => environment.copilotSdkPackage,
  "sdk-version": () => environment.copilotSdk,
  "runtime-version": () => environment.copilotRuntime,
  "node-version": () => environment.node,
  "postgres-version": () => environment.postgres,
  workstation: () => environment.workstation,
  "source-commit": () => environment.sourceCommit.slice(0, 7),
  "source-commit-full": () => environment.sourceCommit,
  "src-url": () => `${repoWeb}/blob/${environment.sourceCommit}`,
  "repo-web": () => repoWeb,
  "pages-url": () => pagesUrl,
  "repo-url": () => repoUrl,
  "repo-name": () => packageJson.name,
  "catalog:rows": catalogRows,
  "load:rows": loadRows,
  "session-cost:rows": sessionCostRows,
  "latency:rows": latencyRows,
  "effort-latency:rows": effortLatencyRows,
  "checks:summary": checksSummary,
  "checks:tested": () => checkTable("tested"),
  "checks:doc": () => checkTable("doc"),
  "checks:untested": () => checkTable("untested"),
  "count:tested": () => String(counts().tested),
  "count:doc": () => String(counts().doc),
  "count:untested": () => String(counts().untested),
  ...Object.fromEntries(Object.entries(CODE_FILES).map(([name, file]) => [`code:${name}`, () => esc(read(file).replace(/\n$/, ""))])),
};

validateEvidence();
let html = read(TEMPLATE);
html = html.replace(/\{\{img:([a-z0-9-]+)\}\}/g, (_, name) => {
  const file = path.join(ROOT, SHOTS, `${name}.png`);
  if (!fs.existsSync(file)) throw new Error(`Missing screen capture: ${path.relative(ROOT, file)}`);
  return dataUri(file);
});
html = html.replace(/\{\{([a-z:-]+)\}\}/g, (match, key) => {
  if (!(key in replacements)) throw new Error(`Unknown placeholder ${match} in ${TEMPLATE}`);
  return replacements[key]();
});
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html);
console.log(`${path.relative(ROOT, outFile) || OUTPUT}  ${(Buffer.byteLength(html) / 1e6).toFixed(2)} MB`);
