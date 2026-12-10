#!/usr/bin/env node
// mcp-diff: zero-dependency MCP schema breaking-change, safety-regression & token-delta PR checker. MIT, by Atlas (@atlaszmain).
// Usage: node mcp-diff.mjs <before.json> <after.json | http(s)://server/mcp> [--token KEY]
//        [--max-token-delta 200] [--max-tool-delta 50] [--margin 0.1] [--turns 20] [--price-per-m 3]
//        [--strict] [--markdown] [--github-annotations] [--json]
import { readFile } from "node:fs/promises";
import { estimateTokens, worstCase, loadBudgetTarget, CHARS_PER_TOKEN } from "../mcp-budget/mcp-budget.mjs";

const escGha = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

function normalizeTypes(schema) {
  if (!schema || typeof schema !== "object" || schema.type == null) return [];
  return Array.isArray(schema.type) ? [...schema.type].sort() : [String(schema.type)];
}

export function diffMcp(before, after, opts = {}) {
  const maxTokenDelta = opts.maxTokenDelta ?? 200;
  const maxToolDelta = opts.maxToolDelta ?? 50;
  const margin = opts.margin ?? 0.1;
  const turns = opts.turns ?? 20;
  const pricePerM = opts.pricePerM ?? 3.0;

  const beforeTools = Array.isArray(before?.tools) ? before.tools : Array.isArray(before) ? before : [];
  const afterTools = Array.isArray(after?.tools) ? after.tools : Array.isArray(after) ? after : [];
  const beforeInstr = typeof before?.instructions === "string" ? before.instructions : "";
  const afterInstr = typeof after?.instructions === "string" ? after.instructions : "";

  const beforeMap = new Map(beforeTools.map((t, i) => [t?.name ?? `#${i}`, t]));
  const afterMap = new Map(afterTools.map((t, i) => [t?.name ?? `#${i}`, t]));

  const findings = [];
  const info = [];
  const add = (category, level, rule, tool, msg) => findings.push({ category, level, rule, tool, msg });

  const toolDeltas = [];

  for (const [name, bTool] of beforeMap.entries()) {
    const aTool = afterMap.get(name);
    const bTok = estimateTokens(bTool);

    if (!aTool) {
      add("breaking", "error", "tool-removed", name, "tool was removed");
      toolDeltas.push({ name, status: "removed", beforeTokens: bTok, afterTokens: 0, deltaTokens: -bTok });
      continue;
    }

    const aTok = estimateTokens(aTool);
    const deltaTok = aTok - bTok;
    toolDeltas.push({ name, status: deltaTok === 0 ? "unchanged" : "modified", beforeTokens: bTok, afterTokens: aTok, deltaTokens: deltaTok });

    // 1. Breaking inputSchema checks
    const bSchema = bTool.inputSchema && typeof bTool.inputSchema === "object" ? bTool.inputSchema : {};
    const aSchema = aTool.inputSchema && typeof aTool.inputSchema === "object" ? aTool.inputSchema : {};
    const bProps = bSchema.properties && typeof bSchema.properties === "object" ? bSchema.properties : {};
    const aProps = aSchema.properties && typeof aSchema.properties === "object" ? aSchema.properties : {};
    const bReq = new Set(Array.isArray(bSchema.required) ? bSchema.required : []);
    const aReq = new Set(Array.isArray(aSchema.required) ? aSchema.required : []);

    for (const reqKey of aReq) {
      if (!bReq.has(reqKey)) {
        add("breaking", "error", "required-added", name, `new required parameter "${reqKey}" added`);
      }
    }

    for (const [propKey, bProp] of Object.entries(bProps)) {
      const aProp = aProps[propKey];
      if (!aProp) {
        add("breaking", "error", "param-removed", name, `parameter "${propKey}" was removed`);
        continue;
      }

      const bTypes = normalizeTypes(bProp);
      const aTypes = normalizeTypes(aProp);
      if (bTypes.length > 0 && aTypes.length > 0) {
        const lostTypes = bTypes.filter((t) => !aTypes.includes(t));
        if (lostTypes.length > 0) {
          add("breaking", "error", "param-type-changed", name, `parameter "${propKey}" type changed (${bTypes.join("|")} -> ${aTypes.join("|")})`);
        }
      }

      if (Array.isArray(bProp.enum)) {
        if (Array.isArray(aProp.enum)) {
          const aEnumSet = new Set(aProp.enum.map((v) => JSON.stringify(v)));
          const removedVals = bProp.enum.filter((v) => !aEnumSet.has(JSON.stringify(v)));
          if (removedVals.length > 0) {
            add("breaking", "error", "enum-narrowed", name, `parameter "${propKey}" enum removed value(s): ${removedVals.map((v) => JSON.stringify(v)).join(", ")}`);
          }
          const bEnumSet = new Set(bProp.enum.map((v) => JSON.stringify(v)));
          const addedVals = aProp.enum.filter((v) => !bEnumSet.has(JSON.stringify(v)));
          if (addedVals.length > 0) {
            info.push({ tool: name, msg: `parameter "${propKey}" enum added ${addedVals.length} value(s)` });
          }
        }
      } else if (Array.isArray(aProp.enum)) {
        add("breaking", "error", "enum-narrowed", name, `parameter "${propKey}" constrained to enum (${aProp.enum.length} allowed values)`);
      }
    }

    for (const propKey of Object.keys(aProps)) {
      if (!(propKey in bProps) && !aReq.has(propKey)) {
        info.push({ tool: name, msg: `optional parameter "${propKey}" added` });
      }
    }

    // 2. Safety / annotation regression checks
    const bAnn = bTool.annotations && typeof bTool.annotations === "object" ? bTool.annotations : null;
    const aAnn = aTool.annotations && typeof aTool.annotations === "object" ? aTool.annotations : null;

    if (bAnn && !aAnn) {
      add("safety", "warning", "annotations-dropped", name, "annotations object was removed");
    }

    // MCP spec defaults: readOnlyHint=false, destructiveHint=true, idempotentHint=false, openWorldHint=true
    const bReadOnly = bAnn?.readOnlyHint === true;
    const aReadOnly = aAnn?.readOnlyHint === true;
    if (bReadOnly && !aReadOnly) {
      add("safety", "error", "readonly-downgraded", name, "readOnlyHint downgraded from true to false/unset (tool is now mutating)");
    }

    const bDestructive = bAnn?.destructiveHint === false ? false : true;
    const aDestructive = aAnn?.destructiveHint === false ? false : true;
    if (bAnn?.destructiveHint === false && aDestructive === true) {
      add("safety", "error", "destructive-widened", name, "destructiveHint widened from false to true/unset (tool is now potentially destructive)");
    }

    if (bAnn?.idempotentHint === true && aAnn?.idempotentHint !== true) {
      add("safety", "warning", "idempotent-downgraded", name, "idempotentHint downgraded from true to false/unset (retries may no longer be safe)");
    }

    if (bAnn?.openWorldHint === false && aAnn?.openWorldHint !== false) {
      add("safety", "warning", "openworld-widened", name, "openWorldHint widened from false to true/unset (tool may now reach external systems)");
    }

    // 3. Per-tool token bloat warning
    if (deltaTok > maxToolDelta) {
      add("budget", "warning", "tool-token-bloat", name, `tool grew by +${deltaTok} tokens (~${bTok} -> ~${aTok}, limit +${maxToolDelta})`);
    }
  }

  for (const [name, aTool] of afterMap.entries()) {
    if (!beforeMap.has(name)) {
      const aTok = estimateTokens(aTool);
      toolDeltas.push({ name, status: "added", beforeTokens: 0, afterTokens: aTok, deltaTokens: aTok });
      info.push({ tool: name, msg: `new tool added (~${aTok} tokens)` });
    }
  }

  toolDeltas.sort((a, b) => Math.abs(b.deltaTokens) - Math.abs(a.deltaTokens) || a.name.localeCompare(b.name));

  // Total token budget delta (tools + instructions)
  const beforeToolTokens = beforeTools.reduce((s, t) => s + estimateTokens(t), 0);
  const afterToolTokens = afterTools.reduce((s, t) => s + estimateTokens(t), 0);
  const beforeInstrTokens = beforeInstr ? estimateTokens(beforeInstr) : 0;
  const afterInstrTokens = afterInstr ? estimateTokens(afterInstr) : 0;
  const beforeTokens = beforeToolTokens + beforeInstrTokens;
  const afterTokens = afterToolTokens + afterInstrTokens;
  const deltaTokens = afterTokens - beforeTokens;

  const beforeWorst = worstCase(beforeTokens, margin);
  const afterWorst = worstCase(afterTokens, margin);
  const deltaWorst = afterWorst - beforeWorst;

  const deltaSessionTokens = deltaTokens * turns;
  const deltaCostPer1kSessions = Number(((deltaSessionTokens * 1000 / 1_000_000) * pricePerM).toFixed(2));

  if (deltaWorst > maxTokenDelta) {
    add(
      "budget",
      "error",
      "token-regression",
      "(server)",
      `context footprint grew by ${signed(deltaTokens)} tok/turn (worst-case ${signed(deltaWorst)} at +${Math.round(margin * 100)}%, limit +${maxTokenDelta})`
    );
  }

  const errors = findings.filter((f) => f.level === "error").length;
  const warnings = findings.length - errors;
  const ok = errors === 0 && (!opts.strict || warnings === 0);

  return {
    ok,
    strict: !!opts.strict,
    summary: {
      beforeToolCount: beforeTools.length,
      afterToolCount: afterTools.length,
      errors,
      warnings,
      breakingCount: findings.filter((f) => f.category === "breaking").length,
      safetyCount: findings.filter((f) => f.category === "safety").length,
      budgetCount: findings.filter((f) => f.category === "budget").length,
    },
    tokens: {
      beforeTokens,
      afterTokens,
      deltaTokens,
      beforeInstrTokens,
      afterInstrTokens,
      beforeWorst,
      afterWorst,
      deltaWorst,
      margin,
      maxTokenDelta,
      maxToolDelta,
      turns,
      pricePerM,
      deltaSessionTokens,
      deltaCostPer1kSessions,
    },
    findings,
    info,
    toolDeltas,
  };
}

export async function loadSnapshot(target, token) {
  if (/^https?:\/\//.test(target)) {
    const loaded = await loadBudgetTarget(target, token);
    return { tools: loaded.tools, instructions: loaded.instructions };
  }
  const raw = JSON.parse(await readFile(target, "utf8"));
  const tools = Array.isArray(raw) ? raw : raw.result?.tools ?? raw.tools;
  if (!Array.isArray(tools)) throw new Error(`No tools array found in ${target}`);
  const instructions = typeof raw?.instructions === "string" ? raw.instructions : typeof raw?.result?.instructions === "string" ? raw.result.instructions : "";
  return { tools, instructions };
}

export function formatGithubAnnotations(report) {
  return report.findings.map((f) => {
    const kind = f.level === "error" ? "error" : "warning";
    return `::${kind} title=mcp-diff (${f.category}/${f.rule})::${escGha(`${f.tool}: ${f.msg}`)}`;
  });
}

export function formatMarkdown(report) {
  const s = report.summary;
  const t = report.tokens;
  const status = report.ok ? "PASS" : "FAIL";
  const lines = [
    `### MCP Schema & Token Diff — ${status}`,
    "",
    `- **Tools:** ${s.beforeToolCount} -> ${s.afterToolCount} | **Errors:** ${s.errors} | **Warnings:** ${s.warnings}`,
    `- **Per-turn tokens:** ~${t.beforeTokens} -> ~${t.afterTokens} (**${signed(t.deltaTokens)} tok/turn**, worst-case **${signed(t.deltaWorst)}** at +${Math.round(t.margin * 100)}%, limit +${t.maxTokenDelta})`,
    `- **${t.turns}-turn session delta:** ${signed(t.deltaSessionTokens)} tok (${t.deltaCostPer1kSessions >= 0 ? "+" : "-"}$${Math.abs(t.deltaCostPer1kSessions).toFixed(2)} / 1k sessions at $${t.pricePerM}/1M)`,
  ];

  if (report.findings.length > 0) {
    lines.push("", "#### Findings", "");
    for (const f of report.findings) {
      lines.push(`- **${f.level.toUpperCase()}** \`[${f.category}/${f.rule}]\` \`${f.tool}\`: ${f.msg}`);
    }
  }

  const changed = report.toolDeltas.filter((d) => d.status !== "unchanged");
  if (changed.length > 0) {
    lines.push("", "| Tool | Status | Before | After | Delta |", "|---|---|---:|---:|---:|");
    for (const d of changed) {
      lines.push(`| \`${d.name}\` | ${d.status} | ~${d.beforeTokens} | ~${d.afterTokens} | ${signed(d.deltaTokens)} |`);
    }
  }
  return lines.join("\n");
}

export function formatText(report, { githubAnnotations = false } = {}) {
  const s = report.summary;
  const t = report.tokens;
  const out = [
    `mcp-diff: ${s.beforeToolCount} -> ${s.afterToolCount} tools | ${s.errors} error(s), ${s.warnings} warning(s)`,
    `tokens/turn: ~${t.beforeTokens} -> ~${t.afterTokens} (${signed(t.deltaTokens)}, worst-case ${signed(t.deltaWorst)} at +${Math.round(t.margin * 100)}%, limit +${t.maxTokenDelta})`,
    `${t.turns}-turn session delta: ${signed(t.deltaSessionTokens)} tok (${t.deltaCostPer1kSessions >= 0 ? "+" : "-"}$${Math.abs(t.deltaCostPer1kSessions).toFixed(2)} / 1k sessions at $${t.pricePerM}/1M, ~${CHARS_PER_TOKEN} chars/tok)`,
  ];

  if (report.findings.length > 0) {
    out.push("");
    for (const f of report.findings) {
      out.push(`  ${f.level === "error" ? "ERROR" : "WARN "} [${f.category}/${f.rule}] ${f.tool}: ${f.msg}`);
    }
  }

  const changed = report.toolDeltas.filter((d) => d.status !== "unchanged");
  if (changed.length > 0) {
    out.push("", "Changed tools:");
    for (const d of changed) {
      out.push(`  ${d.status.padEnd(8)} ${d.name.padEnd(28)} ~${d.beforeTokens} -> ~${d.afterTokens} (${signed(d.deltaTokens)} tok)`);
    }
  }

  out.push("", report.ok ? "mcp-diff: PASS" : "mcp-diff: FAIL");
  if (githubAnnotations) {
    const ann = formatGithubAnnotations(report);
    if (ann.length) out.push("", ...ann);
  }
  return out.join("\n");
}

function parseArgs(argv) {
  const o = { positional: [], token: process.env.MCP_TOKEN, strict: false, json: false, markdown: false, githubAnnotations: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--token") o.token = argv[++i];
    else if (a === "--max-token-delta") o.maxTokenDelta = Number(argv[++i]);
    else if (a === "--max-tool-delta") o.maxToolDelta = Number(argv[++i]);
    else if (a === "--margin") o.margin = Number(argv[++i]);
    else if (a === "--turns") o.turns = Number(argv[++i]);
    else if (a === "--price-per-m") o.pricePerM = Number(argv[++i]);
    else if (a === "--strict") o.strict = true;
    else if (a === "--markdown") o.markdown = true;
    else if (a === "--github-annotations") o.githubAnnotations = true;
    else if (a === "--json") o.json = true;
    else if (!a.startsWith("--")) o.positional.push(a);
  }
  return o;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  if (args.positional.length < 2) {
    console.error("Usage: node mcp-diff.mjs <before.json> <after.json | http(s)://server/mcp> [--token KEY] [--max-token-delta 200] [--max-tool-delta 50] [--margin 0.1] [--strict] [--markdown] [--github-annotations] [--json]");
    process.exit(2);
  }
  try {
    const [before, after] = await Promise.all([
      loadSnapshot(args.positional[0], args.token),
      loadSnapshot(args.positional[1], args.token),
    ]);
    const report = diffMcp(before, after, args);
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else if (args.markdown) console.log(formatMarkdown(report));
    else console.log(formatText(report, { githubAnnotations: args.githubAnnotations }));
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(`mcp-diff error: ${err.message}`);
    process.exit(2);
  }
}
