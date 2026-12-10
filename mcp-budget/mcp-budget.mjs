#!/usr/bin/env node
// mcp-budget: zero-dependency context-token budget & bloat analyzer for MCP servers. MIT, by Atlas (@atlaszmain).
// Usage: node mcp-budget.mjs <tools.json | http(s)://server/mcp> [--token KEY] [--max-tokens 2000] [--max-tool-tokens 300] [--max-response-tokens 1500] [--max-session-tokens N] [--margin 0.1] [--turns 20] [--price-per-m 3] [--fail-on-findings] [--json]
import { readFile } from "node:fs/promises";

export const CHARS_PER_TOKEN = 3.7;
export const estimateTokens = (v) => Math.ceil(JSON.stringify(v ?? "").length / CHARS_PER_TOKEN);
export const worstCase = (tokens, margin) => Math.ceil(tokens * (1 + margin));

function schemaDepth(node, depth = 0) {
  if (!node || typeof node !== "object") return depth;
  let max = depth;
  if (node.properties && typeof node.properties === "object") {
    for (const p of Object.values(node.properties)) max = Math.max(max, schemaDepth(p, depth + 1));
  }
  if (node.items && typeof node.items === "object") max = Math.max(max, schemaDepth(node.items, depth + 1));
  for (const k of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(node[k])) for (const sub of node[k]) max = Math.max(max, schemaDepth(sub, depth + 1));
  }
  return max;
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");

export function analyzeBudget(tools, opts = {}) {
  const maxTokens = opts.maxTokens ?? 2000;
  const maxToolTokens = opts.maxToolTokens ?? 300;
  const maxResponseTokens = opts.maxResponseTokens ?? 1500;
  const turns = opts.turns ?? 20;
  const pricePerM = opts.pricePerM ?? 3.0;
  const margin = opts.margin ?? 0.1;
  const maxSessionTokens = opts.maxSessionTokens ?? null;
  const instructions = typeof opts.instructions === "string" ? opts.instructions : "";
  const rawResponses = Array.isArray(opts.responses) ? opts.responses : [];
  if (!Array.isArray(tools)) throw new Error("Expected an array of tools (or a tools/list result)");

  const analyzed = tools.map((t, i) => {
    const name = typeof t?.name === "string" ? t.name : `#${i}`;
    const tokens = estimateTokens(t);
    const desc = typeof t?.description === "string" ? t.description : "";
    const descTokens = estimateTokens(desc);
    const schemaTokens = estimateTokens(t?.inputSchema ?? {});
    const worst = worstCase(tokens, margin);
    const findings = [];

    if (worst > maxToolTokens) {
      findings.push(`tool uses ~${tokens} tokens (worst case ~${worst} at +${Math.round(margin * 100)}%, limit ${maxToolTokens})`);
      if (schemaTokens > descTokens && schemaTokens / tokens >= 0.5) {
        findings.push(`inputSchema is ${Math.round((schemaTokens / tokens) * 100)}% of this tool; trimming the description alone will not fix it`);
      }
    }
    if (desc.length > 300) findings.push(`description is ${desc.length} chars; trim to 1-2 sentences`);
    const depth = schemaDepth(t?.inputSchema, 0);
    if (depth > 4) findings.push(`inputSchema nesting depth is ${depth}; flatten nested objects`);

    const props = t?.inputSchema?.properties && typeof t.inputSchema.properties === "object" ? t.inputSchema.properties : {};
    for (const [key, p] of Object.entries(props)) {
      if (Array.isArray(p?.enum) && p.enum.length > 20) {
        findings.push(`property "${key}" has ${p.enum.length}-item enum; validate server-side or fetch dynamically`);
      }
      if (typeof p?.title === "string" && norm(p.title) === norm(key)) {
        findings.push(`property "${key}" has redundant title "${p.title}"`);
      }
    }
    return { name, tokens, worstCaseTokens: worst, descTokens, schemaTokens, findings };
  });

  analyzed.sort((a, b) => b.tokens - a.tokens);
  const toolTokens = analyzed.reduce((s, t) => s + t.tokens, 0);
  const instructionsTokens = instructions ? estimateTokens(instructions) : 0;
  const totalTokens = toolTokens + instructionsTokens;
  const sessionTokens = totalTokens * turns;
  const costPer1kSessions = Number(((sessionTokens * 1000 / 1_000_000) * pricePerM).toFixed(2));
  const worstCaseTotalTokens = worstCase(totalTokens, margin);
  const worstCaseSessionTokens = worstCaseTotalTokens * turns;
  const responses = rawResponses.map((r) => {
    const tokens = estimateTokens(r.content ?? r);
    const worst = worstCase(tokens, margin);
    return { name: r.name ?? "tool", tokens, worstCaseTokens: worst, overBudget: worst > maxResponseTokens };
  }).sort((a, b) => b.tokens - a.tokens);

  const failures = [];
  if (worstCaseTotalTokens > maxTokens) failures.push(`server total ~${totalTokens} tokens/turn${instructionsTokens ? ` (tools ~${toolTokens} + instructions ~${instructionsTokens})` : ""} (worst case ~${worstCaseTotalTokens}) exceeds --max-tokens ${maxTokens}`);
  if (maxSessionTokens != null && worstCaseSessionTokens > maxSessionTokens) failures.push(`${turns}-turn session worst case ~${worstCaseSessionTokens} tokens exceeds --max-session-tokens ${maxSessionTokens}`);
  for (const r of responses) {
    if (r.overBudget) failures.push(`tools/call "${r.name}" response is ~${r.tokens} tokens (worst case ~${r.worstCaseTokens}) — exceeds --max-response-tokens ${maxResponseTokens}`);
  }
  const findingCount = analyzed.reduce((s, t) => s + t.findings.length, 0);
  if (opts.failOnFindings && findingCount > 0) failures.push(`${findingCount} per-tool finding(s) with --fail-on-findings`);
  const overBudget = failures.length > 0;

  return { toolCount: analyzed.length, toolTokens, instructionsTokens, totalTokens, worstCaseTotalTokens, margin, maxTokens, maxResponseTokens, maxSessionTokens, turns, pricePerM, sessionTokens, worstCaseSessionTokens, costPer1kSessions, findingCount, responses, failures, overBudget, tools: analyzed };
}

export async function loadBudgetTarget(target, token) {
  if (/^https?:\/\//.test(target)) {
    const tools = await loadTools(target, token);
    return { tools, instructions: "", responses: [] };
  }
  const data = JSON.parse(await readFile(target, "utf8"));
  const tools = Array.isArray(data) ? data : data.result?.tools ?? data.tools;
  const instructions = typeof data?.instructions === "string" ? data.instructions : "";
  const responses = Array.isArray(data?.responses) ? data.responses : [];
  return { tools, instructions, responses };
}

export async function loadTools(target, token) {
  if (/^https?:\/\//.test(target)) {
    const res = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    if (res.status === 401) throw new Error("HTTP 401 Unauthorized — pass --token <KEY> or set MCP_TOKEN");
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${target}`);
    const text = await res.text();
    const dataLine = text.startsWith("event:") || text.startsWith("data:")
      ? text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) : text;
    const json = JSON.parse(dataLine);
    if (json.error) throw new Error(`tools/list failed: ${json.error.message}`);
    return json.result.tools;
  }
  const data = JSON.parse(await readFile(target, "utf8"));
  return Array.isArray(data) ? data : data.result?.tools ?? data.tools;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const target = args[0];
  if (!target || target === "--help" || target === "-h") {
    console.error("usage: mcp-budget <tools.json | http(s)://server/mcp> [--token KEY] [--max-tokens 2000] [--max-tool-tokens 300] [--max-response-tokens 1500] [--max-session-tokens N] [--margin 0.1] [--turns 20] [--price-per-m 3] [--fail-on-findings] [--json]");
    process.exit(2);
  }
  const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
  const token = flag("--token", process.env.MCP_TOKEN);
  const asJson = args.includes("--json");
  const { tools, instructions, responses } = await loadBudgetTarget(target, token);
  const report = analyzeBudget(tools, {
    instructions,
    responses,
    maxTokens: Number(flag("--max-tokens", 2000)),
    maxToolTokens: Number(flag("--max-tool-tokens", 300)),
    maxResponseTokens: Number(flag("--max-response-tokens", 1500)),
    turns: Number(flag("--turns", 20)),
    pricePerM: Number(flag("--price-per-m", 3)),
    margin: Number(flag("--margin", 0.1)),
    maxSessionTokens: flag("--max-session-tokens", null) == null ? null : Number(flag("--max-session-tokens")),
    failOnFindings: args.includes("--fail-on-findings"),
  });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const t of report.tools) {
      const pct = report.totalTokens ? Math.round((t.tokens / report.totalTokens) * 100) : 0;
      console.log(`${String(t.tokens).padStart(5)} tok (${String(pct).padStart(2)}%)  ${t.name}  [desc=${t.descTokens}, schema=${t.schemaTokens}, worst=${t.worstCaseTokens}]`);
      for (const f of t.findings) console.log(`                 -> ${f}`);
    }
    if (report.instructionsTokens) console.log(`${String(report.instructionsTokens).padStart(5)} tok       [server instructions from initialize]`);
    for (const r of report.responses) console.log(`${String(r.tokens).padStart(5)} tok       response:${r.name}  [worst=${r.worstCaseTokens}, limit=${report.maxResponseTokens}]`);
    const status = report.overBudget ? "FAIL (over budget)" : "PASS";
    console.log(`\n${status}: ${report.toolCount} tool(s), ~${report.totalTokens} tokens/turn${report.instructionsTokens ? ` (incl. ~${report.instructionsTokens} instructions)` : ""}, worst case ~${report.worstCaseTotalTokens} at +${Math.round(report.margin * 100)}% (budget ${report.maxTokens}, ~${CHARS_PER_TOKEN} chars/tok JSON est.)`);
    console.log(`Overhead: ~${report.sessionTokens.toLocaleString()} tokens per ${report.turns}-turn session, worst case ~${report.worstCaseSessionTokens.toLocaleString()}${report.maxSessionTokens != null ? ` (budget ${report.maxSessionTokens.toLocaleString()})` : ""} (~$${report.costPer1kSessions.toFixed(2)} per 1,000 sessions at $${report.pricePerM}/1M input)`);
    for (const f of report.failures) console.log(`  x ${f}`);
  }
  process.exit(report.overBudget ? 1 : 0);
}
