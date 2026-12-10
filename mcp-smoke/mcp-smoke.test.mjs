import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { smoke, sampleArgs } from "./mcp-smoke.mjs";

async function serve(server) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((r) => server.close(r)) };
}

test("sampleArgs fills required fields from the schema", () => {
  assert.deepEqual(sampleArgs({ type: "object", required: ["q", "n", "mode", "tags", "opts"], properties: {
    q: { type: "string" }, n: { type: "integer", minimum: 5 }, mode: { enum: ["fast", "slow"] },
    tags: { type: "array", items: { type: "string" }, minItems: 1 },
    opts: { type: "object", required: ["dry"], properties: { dry: { type: "boolean" } } } } }),
    { q: "smoke test", n: 5, mode: "fast", tags: ["smoke test"], opts: { dry: false } });
});

test("a healthy authenticated server passes every smoke check", async () => {
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer k_test") return res.writeHead(401).end();
    let body = ""; for await (const c of req) body += c;
    const { id, method, params } = JSON.parse(body);
    const reply = (result) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (id === undefined) return res.writeHead(202).end();
    if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "good", version: "1.0.0" } });
    if (method === "tools/list") return reply({ tools: [
      { name: "search_docs", description: "Searches the documentation and returns the best matching pages.", inputSchema: { type: "object", properties: { query: { type: "string", description: "Search text" } }, required: ["query"] }, annotations: { readOnlyHint: true } },
      { name: "get_page", description: "Returns one documentation page by its id.", inputSchema: { type: "object", properties: { id: { type: "string", description: "Page id" } }, required: ["id"] }, annotations: { readOnlyHint: true } } ] });
    if (method === "tools/call" && ["search_docs", "get_page"].includes(params.name)) return reply({ content: [{ type: "text", text: "ok" }] });
    return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown tool" } }));
  });
  const app = await serve(server);
  try {
    const results = await smoke(app.url, { token: "k_test" });
    assert.deepEqual(results.filter((r) => r.ok === false), []);
    assert.equal(results.filter((r) => r.name.startsWith("call ")).length, 2);
  } finally { await app.close(); }
});

test("flags a broken server: bad content, crashing tool, unlinted schema, write tool skipped", async () => {
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const { id, method, params } = JSON.parse(body);
    const reply = (result) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (id === undefined) return res.writeHead(202).end();
    if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "bad" } });
    if (method === "tools/list") return reply({ tools: [
      { name: "get", description: "Gets a record by id from the store.", inputSchema: { type: "object", properties: { id: { type: "string", description: "Record id" } }, required: ["id"] }, annotations: { readOnlyHint: true } },
      { name: "boom", description: "x", inputSchema: { type: "object", properties: {}, required: ["nope"] }, annotations: { readOnlyHint: true } },
      { name: "delete_all", description: "Deletes every record in the store.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true } } ] });
    if (params.name === "get") return reply({ content: "not an array" });
    if (params.name === "boom") return res.writeHead(200, { "Content-Type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "kaboom" } })}\n\n`);
    return reply({ content: [{ type: "text", text: "ok" }] });
  });
  const app = await serve(server);
  try {
    const results = await smoke(app.url);
    const failed = results.filter((r) => r.ok === false).map((r) => r.name);
    assert.deepEqual(failed, ["server declares tools capability", "mcp-lint: 0 errors", "call get returns content[]",
      "call boom returns content[]", "unknown tool is rejected"]);
    assert.equal(results.find((r) => r.name === "call delete_all").skip, "not readOnlyHint");
  } finally { await app.close(); }
});
