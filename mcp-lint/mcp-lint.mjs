#!/usr/bin/env node
// mcp-lint: zero-dependency linter for MCP tool definitions. MIT, by Atlas (@atlaszmain).
// Usage: node mcp-lint.mjs tools.json | node mcp-lint.mjs http://localhost:8787/mcp [--token KEY]
import { readFile } from "node:fs/promises";

const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const JSON_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
const MUTATING_VERB_RE = /^(create|add|insert|update|edit|patch|set|put|write|delete|remove|drop|destroy|purge|void|cancel|refund|charge|send|post|publish|deploy|reset|revoke|archive|transfer|approve|reject)(_|-|[A-Z])/;
const words = (d) => new Set(d.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const jaccard = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / (a.size + b.size - n || 1); };

export function lintTools(tools) {
  const issues = [];
  const add = (level, tool, msg) => issues.push({ level, tool, msg });
  if (!Array.isArray(tools)) return [{ level: "error", tool: "-", msg: "Expected an array of tools (or a tools/list result)" }];
  if (tools.length === 0) add("warn", "-", "Server exposes zero tools");

  const seen = new Set();
  const descs = [];
  for (const [i, t] of tools.entries()) {
    const name = typeof t?.name === "string" ? t.name : `#${i}`;
    if (!NAME_RE.test(t?.name ?? "")) add("error", name, "name must match ^[a-zA-Z0-9_-]{1,64}$");
    if (seen.has(name)) add("error", name, "duplicate tool name");
    seen.add(name);

    const desc = typeof t?.description === "string" ? t.description.trim() : "";
    if (desc.length < 20) add("warn", name, "description under 20 chars; models pick tools by description");
    if (desc) {
      const w = words(desc);
      for (const [other, ow] of descs) {
        if (jaccard(w, ow) >= 0.75) add("warn", name, `description is near-identical to "${other}"; the model can't tell them apart`);
      }
      descs.push([name, w]);
    }

    const a = t?.annotations;
    if (!a || !HINTS.some((h) => typeof a[h] === "boolean")) {
      add("warn", name, "no annotations (readOnlyHint/destructiveHint); clients can't tell if it changes the world");
    } else {
      for (const h of HINTS) if (h in a && typeof a[h] !== "boolean") add("error", name, `annotations.${h} must be a boolean`);
      if (a.readOnlyHint === true && a.destructiveHint === true) add("error", name, "annotations: readOnlyHint and destructiveHint are both true");
      else if (a.readOnlyHint === true && ("destructiveHint" in a || "idempotentHint" in a)) add("warn", name, "annotations: destructiveHint/idempotentHint are ignored when readOnlyHint is true");
      if (a.readOnlyHint === true && MUTATING_VERB_RE.test(name)) add("warn", name, `annotations: readOnlyHint is true, but name "${name}" suggests a write/mutating action`);
      if (a.readOnlyHint !== true && !("destructiveHint" in a)) add("warn", name, "annotations: write tool without destructiveHint; the spec default is destructiveHint: true");
    }

    const s = t?.inputSchema;
    if (!s || typeof s !== "object") { add("error", name, "missing inputSchema"); continue; }
    if (s.type !== "object") add("error", name, 'inputSchema.type must be "object"');
    const props = s.properties && typeof s.properties === "object" ? s.properties : {};
    for (const r of Array.isArray(s.required) ? s.required : []) {
      if (!(r in props)) add("error", name, `required field "${r}" is not in properties`);
    }
    if (s.required !== undefined && !Array.isArray(s.required)) add("error", name, "inputSchema.required must be an array");
    for (const [key, p] of Object.entries(props)) {
      const types = [].concat(p?.type ?? []);
      if (types.length === 0 && !p?.enum && !p?.anyOf && !p?.oneOf && !p?.$ref) add("warn", name, `property "${key}" has no type`);
      for (const ty of types) if (!JSON_TYPES.has(ty)) add("error", name, `property "${key}" has invalid type "${ty}"`);
      if (!p?.description) add("warn", name, `property "${key}" has no description`);
      if (Array.isArray(p?.enum) && p.enum.length === 0) add("error", name, `property "${key}" has an empty enum`);
      if (types.includes("array") && !p?.items) add("warn", name, `array property "${key}" has no items schema`);
    }
  }
  return issues;
}

async function loadTools(target, token) {
  if (/^https?:\/\//.test(target)) {
    const res = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const text = await res.text();
    const json = JSON.parse(text.startsWith("event:") || text.startsWith("data:")
      ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text);
    if (json.error) throw new Error(`tools/list failed: ${json.error.message}`);
    return json.result.tools;
  }
  const data = JSON.parse(await readFile(target, "utf8"));
  return Array.isArray(data) ? data : data.result?.tools ?? data.tools;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [target, ...rest] = process.argv.slice(2);
  if (!target) { console.error("usage: mcp-lint <tools.json | http(s)://server/mcp> [--token KEY]"); process.exit(2); }
  const ti = rest.indexOf("--token");
  const tools = await loadTools(target, ti >= 0 ? rest[ti + 1] : process.env.MCP_TOKEN);
  const issues = lintTools(tools);
  for (const i of issues) console.log(`${i.level === "error" ? "ERROR" : "WARN "}  ${i.tool}: ${i.msg}`);
  const errors = issues.filter((i) => i.level === "error").length;
  console.log(`\n${tools.length} tool(s), ${errors} error(s), ${issues.length - errors} warning(s)`);
  process.exit(errors ? 1 : 0);
}
