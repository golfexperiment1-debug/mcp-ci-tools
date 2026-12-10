import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { analyzeBudget, loadTools } from "./mcp-budget.mjs";

const execFileAsync = promisify(execFile);
const dir = dirname(fileURLToPath(import.meta.url));
const cli = join(dir, "mcp-budget.mjs");

test("detects long description, giant enum, redundant title, deep nesting, and tool limit", async () => {
  const tools = await loadTools(join(dir, "example-bloated-tools.json"));
  const report = analyzeBudget(tools, { maxTokens: 300, maxToolTokens: 250 });
  assert.equal(report.toolCount, 2);
  assert.equal(report.overBudget, true);
  assert.equal(report.tools[0].name, "search_invoices");
  const joined = report.tools[0].findings.join(" | ");
  assert.match(joined, /tool uses ~\d+ tokens/);
  assert.match(joined, /description is \d+ chars/);
  assert.match(joined, /30-item enum/);
  assert.match(joined, /redundant title "Currency"/);
  assert.match(joined, /nesting depth is 5/);
  assert.equal(report.tools[1].findings.length, 0);
});

test("lean toolset passes budget with zero findings", () => {
  const tools = [
    {
      name: "ping",
      description: "Check server health.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const report = analyzeBudget(tools, { maxTokens: 500, maxToolTokens: 200, turns: 10, pricePerM: 3 });
  assert.equal(report.overBudget, false);
  assert.equal(report.tools[0].findings.length, 0);
  assert.equal(report.sessionTokens, report.totalTokens * 10);
});

test("loads tools from live Streamable HTTP server (SSE + Bearer auth)", async () => {
  const sampleTools = [
    {
      name: "echo",
      description: "Return the provided text.",
      inputSchema: { type: "object", properties: { text: { type: "string", description: "Input text" } }, required: ["text"] },
    },
  ];
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== "Bearer secret123") {
      res.writeHead(401).end("unauthorized");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: sampleTools } })}\n\n`);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  const url = `http://127.0.0.1:${port}/mcp`;
  try {
    await assert.rejects(() => loadTools(url), /HTTP 401 Unauthorized/);
    const tools = await loadTools(url, "secret123");
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "echo");
  } finally {
    srv.close();
  }
});

test("CLI exits 1 when over budget and emits valid --json", async () => {
  let failed = false;
  try {
    await execFileAsync(process.execPath, [cli, join(dir, "example-bloated-tools.json"), "--max-tokens", "200", "--json"]);
  } catch (err) {
    failed = true;
    assert.equal(err.code, 1);
    const parsed = JSON.parse(err.stdout);
    assert.equal(parsed.overBudget, true);
    assert.equal(parsed.toolCount, 2);
  }
  assert.equal(failed, true);

  const { stdout } = await execFileAsync(process.execPath, [cli, join(dir, "example-bloated-tools.json"), "--max-tokens", "5000"]);
  assert.match(stdout, /^PASS:/m);
});

test("server-total gate catches many small tools that each pass the per-tool limit", () => {
  const tools = Array.from({ length: 30 }, (_, i) => ({
    name: `tool_${i}`,
    description: "x".repeat(200),
    inputSchema: { type: "object", properties: { q: { type: "string", description: "y".repeat(500) } } },
  }));
  const report = analyzeBudget(tools, { maxTokens: 2000, maxToolTokens: 300, turns: 20, maxSessionTokens: 100000 });
  assert.equal(report.findingCount, 0);
  assert.equal(report.overBudget, true);
  assert.equal(report.failures.length, 2);
  assert.match(report.failures[0], /server total/);
  assert.match(report.failures[1], /20-turn session worst case/);
});

test("+10% margin flags borderline tools and points at schema-dominated weight", () => {
  const tool = { name: "borderline", description: "Search.", inputSchema: { type: "object", properties: { q: { type: "string", description: "z".repeat(900) } } } };
  const r0 = analyzeBudget([tool], { maxToolTokens: 300, margin: 0 });
  const r10 = analyzeBudget([tool], { maxToolTokens: 300, margin: 0.1 });
  assert.ok(r0.tools[0].tokens <= 300 && r0.tools[0].findings.length === 0);
  assert.ok(r10.tools[0].worstCaseTokens > 300);
  assert.match(r10.tools[0].findings.join(" | "), /worst case/);
  assert.match(r10.tools[0].findings.join(" | "), /inputSchema is \d+% of this tool/);
  assert.equal(analyzeBudget([tool], { maxToolTokens: 300, failOnFindings: true }).overBudget, true);
});

test("counts initialize instructions in per-turn total and gates bloated tools/call responses", () => {
  const tools = [{ name: "list_logs", description: "List recent logs.", inputSchema: { type: "object", properties: {} } }];
  const report = analyzeBudget(tools, {
    instructions: "Always paginate carefully. ".repeat(40),
    responses: [{ name: "list_logs", content: [{ type: "text", text: "log-line ".repeat(700) }] }],
    maxTokens: 300,
    maxResponseTokens: 1500,
  });
  assert.ok(report.instructionsTokens > 200);
  assert.equal(report.totalTokens, report.toolTokens + report.instructionsTokens);
  assert.equal(report.overBudget, true);
  assert.ok(report.failures.some((f) => f.includes("instructions")));
  assert.ok(report.failures.some((f) => f.includes('tools/call "list_logs" response')));
});
