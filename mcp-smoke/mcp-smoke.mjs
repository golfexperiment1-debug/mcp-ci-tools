#!/usr/bin/env node
// mcp-smoke: zero-dependency CI smoke test for Streamable HTTP MCP servers (Node 20+, MIT).
import { lintTools } from "../mcp-lint/mcp-lint.mjs";

export function sampleArgs(schema = {}) {
  const sample = (s = {}) => {
    if (s.enum) return s.enum[0];
    if (s.default !== undefined) return s.default;
    switch (s.type) {
      case "string": return s.format === "email" ? "smoke@example.com" : "smoke test";
      case "integer": case "number": return s.minimum ?? 1;
      case "boolean": return false;
      case "array": return s.minItems ? [sample(s.items)] : [];
      case "object": return sampleArgs(s);
      default: return null;
    }
  };
  const out = {};
  for (const k of schema.required ?? []) out[k] = sample(schema.properties?.[k]);
  return out;
}

export function makeClient(url, token) {
  let session, id = 0;
  return async function rpc(method, params, notify = false) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { "Mcp-Session-Id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", method, ...(notify ? {} : { id: ++id }), ...(params ? { params } : {}) }),
    });
    session = res.headers.get("mcp-session-id") ?? session;
    const text = await res.text();
    if (notify) return { status: res.status };
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line ? line.slice(5) : text);
  };
}

export async function smokeDetailed(url, { token, callWrites = false } = {}) {
  const rpc = makeClient(url, token), results = [], responses = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });

  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "mcp-smoke", version: "1.1.0" } });
  const instructions = typeof init.result?.instructions === "string" ? init.result.instructions : "";
  check("initialize returns protocolVersion", init.result?.protocolVersion, init.result?.protocolVersion ?? init.error?.message);
  check("initialize returns serverInfo.name", init.result?.serverInfo?.name);
  check("server declares tools capability", init.result?.capabilities?.tools);
  const n = await rpc("notifications/initialized", undefined, true);
  check("notifications/initialized accepted", n.status < 300, `HTTP ${n.status}`);

  const list = await rpc("tools/list", {});
  const tools = list.result?.tools ?? [];
  check("tools/list returns tools", tools.length, `${tools.length} tool(s)`);
  const errs = lintTools(tools).filter((i) => i.level === "error");
  check("mcp-lint: 0 errors", !errs.length, errs.map((e) => `${e.tool}: ${e.msg}`).join("; "));

  for (const t of tools) {
    if (t.annotations?.readOnlyHint !== true && !callWrites) { results.push({ name: `call ${t.name}`, skip: "not readOnlyHint" }); continue; }
    const r = await rpc("tools/call", { name: t.name, arguments: sampleArgs(t.inputSchema) });
    const c = r.result?.content;
    if (Array.isArray(c)) responses.push({ name: t.name, content: c });
    check(`call ${t.name} returns content[]`, Array.isArray(c) && c.every((x) => typeof x?.type === "string"),
      r.error ? `error ${r.error.code}: ${r.error.message}` : r.result?.isError ? "isError: true" : Array.isArray(c) ? `${c.length} item(s)` : `content is ${typeof c}, not an array`);
  }
  const bad = await rpc("tools/call", { name: "__mcp_smoke_missing__", arguments: {} });
  check("unknown tool is rejected", bad.error || bad.result?.isError, bad.error ? `error ${bad.error.code}` : "");
  return { checks: results, instructions, tools, responses };
}

export async function smoke(url, opts = {}) {
  return (await smokeDetailed(url, opts)).checks;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, ...rest] = process.argv.slice(2);
  if (!url) { console.error("usage: mcp-smoke <http(s)://server/mcp> [--token KEY] [--call-writes]"); process.exit(2); }
  const ti = rest.indexOf("--token");
  const results = await smoke(url, { token: ti >= 0 ? rest[ti + 1] : process.env.MCP_TOKEN, callWrites: rest.includes("--call-writes") })
    .catch((e) => { console.log(`FAIL  ${e.message}${/HTTP 401/.test(e.message) ? " (missing or wrong --token?)" : ""}`); process.exit(1); });
  for (const r of results) console.log(`${r.skip ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.name}${r.skip ? ` (${r.skip})` : r.detail ? `  ${r.detail}` : ""}`);
  const failed = results.filter((r) => r.ok === false).length;
  console.log(`\n${results.length} check(s), ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
