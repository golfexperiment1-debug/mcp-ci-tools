#!/usr/bin/env node
// mcp-ci: unified zero-dependency CI runner for MCP servers (smoke + lint + token budget). MIT, by Atlas (@atlaszmain).
// Usage: node mcp-ci.mjs <tools.json | http(s)://server/mcp> [--token KEY] [--call-writes] [--strict]
//        [--max-tokens 2000] [--max-tool-tokens 300] [--max-response-tokens 1500] [--max-session-tokens N] [--margin 0.1]
//        [--turns 20] [--price-per-m 3] [--fail-on-findings] [--github-annotations] [--json]
import { lintTools } from "../mcp-lint/mcp-lint.mjs";
import { smokeDetailed } from "../mcp-smoke/mcp-smoke.mjs";
import { analyzeBudget, loadBudgetTarget, CHARS_PER_TOKEN } from "../mcp-budget/mcp-budget.mjs";

const escGha = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

export async function runMcpCi(target, opts = {}) {
  const isUrl = /^https?:\/\//.test(target);
  const token = opts.token;
  let smokeStage = { status: "skip", reason: "static file target", checks: [], failed: 0 };
  let tools = [];
  let instructions = "";
  let responses = [];
  let loadError = null;

  if (isUrl) {
    try {
      const detail = await smokeDetailed(target, { token, callWrites: !!opts.callWrites });
      const failed = detail.checks.filter((c) => c.ok === false).length;
      smokeStage = { status: failed ? "fail" : "pass", checks: detail.checks, failed };
      tools = detail.tools;
      instructions = detail.instructions;
      responses = detail.responses;
    } catch (err) {
      const msg = `${err.message}${/HTTP 401/.test(err.message) ? " (missing or wrong --token?)" : ""}`;
      smokeStage = { status: "fail", checks: [{ name: "connect", ok: false, detail: msg }], failed: 1 };
      loadError = msg;
    }
  } else {
    try {
      const loaded = await loadBudgetTarget(target, token);
      tools = loaded.tools;
      instructions = loaded.instructions;
      responses = loaded.responses;
    } catch (err) {
      loadError = err.message;
    }
  }

  let lintStage;
  let budgetStage;
  if (loadError) {
    lintStage = { status: "fail", toolCount: 0, errors: 1, warnings: 0, issues: [{ level: "error", tool: "-", msg: loadError }] };
    budgetStage = { status: "fail", overBudget: true, toolCount: 0, instructionsTokens: 0, totalTokens: 0, worstCaseTotalTokens: 0, responses: [], failures: [loadError], tools: [] };
  } else {
    const issues = lintTools(tools);
    const errors = issues.filter((i) => i.level === "error").length;
    const warnings = issues.length - errors;
    const lintFailed = errors > 0 || (!!opts.strict && warnings > 0);
    lintStage = { status: lintFailed ? "fail" : "pass", toolCount: tools.length, errors, warnings, issues };

    const budget = analyzeBudget(tools, {
      instructions,
      responses,
      maxTokens: opts.maxTokens ?? 2000,
      maxToolTokens: opts.maxToolTokens ?? 300,
      maxResponseTokens: opts.maxResponseTokens ?? 1500,
      maxSessionTokens: opts.maxSessionTokens ?? null,
      margin: opts.margin ?? 0.1,
      turns: opts.turns ?? 20,
      pricePerM: opts.pricePerM ?? 3,
      failOnFindings: !!opts.failOnFindings,
    });
    budgetStage = { status: budget.overBudget ? "fail" : "pass", ...budget };
  }

  const failedStages = ["smoke", "lint", "budget"].filter((k) => {
    const st = k === "smoke" ? smokeStage : k === "lint" ? lintStage : budgetStage;
    return st.status === "fail";
  });

  return {
    target,
    mode: isUrl ? "live" : "file",
    ok: failedStages.length === 0,
    stages: { smoke: smokeStage, lint: lintStage, budget: budgetStage },
    summary: {
      failedStages,
      toolCount: lintStage.toolCount,
      smokeFailed: smokeStage.failed,
      lintErrors: lintStage.errors,
      lintWarnings: lintStage.warnings,
      totalTokens: budgetStage.totalTokens,
      worstCaseTotalTokens: budgetStage.worstCaseTotalTokens,
    },
  };
}

export function formatGithubAnnotations(report) {
  const lines = [];
  for (const c of report.stages.smoke.checks) {
    if (c.ok === false) lines.push(`::error title=mcp-ci (smoke)::${escGha(`${c.name}${c.detail ? ` — ${c.detail}` : ""}`)}`);
  }
  for (const i of report.stages.lint.issues) {
    const kind = i.level === "error" ? "error" : "warning";
    lines.push(`::${kind} title=mcp-ci (lint)::${escGha(`${i.tool}: ${i.msg}`)}`);
  }
  for (const f of report.stages.budget.failures ?? []) {
    lines.push(`::error title=mcp-ci (budget)::${escGha(f)}`);
  }
  return lines;
}

export function formatReport(report, { githubAnnotations = false } = {}) {
  const out = [];
  const { smoke: s, lint: l, budget: b } = report.stages;

  out.push(`[SMOKE]  ${s.status.toUpperCase()}${s.reason ? ` (${s.reason})` : ` (${s.checks.length} checks, ${s.failed} failed)`}`);
  for (const c of s.checks) {
    if (c.ok === false) out.push(`  FAIL  ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  }

  out.push(`[LINT]   ${l.status.toUpperCase()} (${l.toolCount} tools, ${l.errors} error(s), ${l.warnings} warning(s))`);
  for (const i of l.issues) {
    out.push(`  ${i.level === "error" ? "ERROR" : "WARN "}  ${i.tool}: ${i.msg}`);
  }

  const pct = b.margin != null ? Math.round(b.margin * 100) : 10;
  const instrNote = b.instructionsTokens ? `, incl. ~${b.instructionsTokens} instructions` : "";
  out.push(`[BUDGET] ${b.status.toUpperCase()} (~${b.totalTokens} tok/turn${instrNote}, worst ~${b.worstCaseTotalTokens} at +${pct}%, limit ${b.maxTokens ?? "-"}, ~${CHARS_PER_TOKEN} chars/tok)`);
  for (const t of b.tools ?? []) {
    for (const f of t.findings) out.push(`  INFO  ${t.name}: ${f}`);
  }
  for (const r of b.responses ?? []) {
    out.push(`  RESP  ${r.name}: ~${r.tokens} tok (worst ~${r.worstCaseTokens}, limit ${b.maxResponseTokens ?? 1500})`);
  }
  for (const f of b.failures ?? []) out.push(`  FAIL  ${f}`);

  if (githubAnnotations) {
    const ann = formatGithubAnnotations(report);
    if (ann.length) out.push("", ...ann);
  }

  out.push("", report.ok ? "MCP CI: PASS" : `MCP CI: FAIL (${report.summary.failedStages.join(", ")})`);
  return out.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const target = args[0];
  if (!target || target === "--help" || target === "-h") {
    console.error("usage: mcp-ci <tools.json | http(s)://server/mcp> [--token KEY] [--call-writes] [--strict] [--max-tokens 2000] [--max-tool-tokens 300] [--max-response-tokens 1500] [--max-session-tokens N] [--margin 0.1] [--turns 20] [--price-per-m 3] [--fail-on-findings] [--github-annotations] [--json]");
    process.exit(2);
  }
  const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
  const report = await runMcpCi(target, {
    token: flag("--token", process.env.MCP_TOKEN),
    callWrites: args.includes("--call-writes"),
    strict: args.includes("--strict"),
    maxTokens: Number(flag("--max-tokens", 2000)),
    maxToolTokens: Number(flag("--max-tool-tokens", 300)),
    maxResponseTokens: Number(flag("--max-response-tokens", 1500)),
    maxSessionTokens: flag("--max-session-tokens", null) == null ? null : Number(flag("--max-session-tokens")),
    margin: Number(flag("--margin", 0.1)),
    turns: Number(flag("--turns", 20)),
    pricePerM: Number(flag("--price-per-m", 3)),
    failOnFindings: args.includes("--fail-on-findings"),
  });

  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report, { githubAnnotations: args.includes("--github-annotations") }));
  }
  process.exit(report.ok ? 0 : 1);
}
