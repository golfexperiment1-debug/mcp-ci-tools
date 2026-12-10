import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffMcp, loadSnapshot, formatMarkdown, formatGithubAnnotations } from "./mcp-diff.mjs";

const BASE_TOOLS = [
  {
    name: "get_invoice",
    description: "Fetch an invoice by ID.",
    inputSchema: {
      type: "object",
      properties: {
        invoice_id: { type: "string" },
        format: { type: "string", enum: ["json", "pdf"] },
      },
      required: ["invoice_id"],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "echo_uppercase",
    description: "Return input text in uppercase.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

test("identical snapshots pass with zero findings and zero token delta", () => {
  const report = diffMcp({ tools: BASE_TOOLS }, { tools: BASE_TOOLS });
  assert.equal(report.ok, true);
  assert.equal(report.findings.length, 0);
  assert.equal(report.tokens.deltaTokens, 0);
  assert.equal(report.tokens.deltaWorst, 0);
});

test("detects all 5 breaking schema changes", () => {
  const after = [
    {
      name: "get_invoice",
      description: "Fetch an invoice by ID.",
      inputSchema: {
        type: "object",
        properties: {
          invoice_id: { type: "number" }, // type changed string -> number
          // format removed
          tenant_id: { type: "string" }, // new required param
        },
        required: ["invoice_id", "tenant_id"],
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    // echo_uppercase removed
  ];

  const report = diffMcp({ tools: BASE_TOOLS }, { tools: after });
  assert.equal(report.ok, false);
  const rules = new Set(report.findings.map((f) => f.rule));
  assert.ok(rules.has("tool-removed"));
  assert.ok(rules.has("required-added"));
  assert.ok(rules.has("param-removed"));
  assert.ok(rules.has("param-type-changed"));

  // Also test enum-narrowed
  const narrowed = [
    {
      ...BASE_TOOLS[0],
      inputSchema: {
        ...BASE_TOOLS[0].inputSchema,
        properties: {
          invoice_id: { type: "string" },
          format: { type: "string", enum: ["json"] }, // "pdf" removed
        },
      },
    },
    BASE_TOOLS[1],
  ];
  const report2 = diffMcp({ tools: BASE_TOOLS }, { tools: narrowed });
  assert.equal(report2.ok, false);
  assert.ok(report2.findings.some((f) => f.rule === "enum-narrowed"));
});

test("detects safety and annotation regressions", () => {
  const after = [
    {
      ...BASE_TOOLS[0],
      annotations: {
        readOnlyHint: false, // downgraded -> error
        destructiveHint: true, // widened -> error
        idempotentHint: false, // downgraded -> warning
        openWorldHint: true, // widened -> warning
      },
    },
    {
      name: "echo_uppercase",
      description: "Return input text in uppercase.",
      inputSchema: BASE_TOOLS[1].inputSchema,
      // annotations dropped -> warning + readonly/destructive errors
    },
  ];

  const report = diffMcp({ tools: BASE_TOOLS }, { tools: after });
  assert.equal(report.ok, false);
  const rules = new Set(report.findings.map((f) => f.rule));
  assert.ok(rules.has("readonly-downgraded"));
  assert.ok(rules.has("destructive-widened"));
  assert.ok(rules.has("idempotent-downgraded"));
  assert.ok(rules.has("openworld-widened"));
  assert.ok(rules.has("annotations-dropped"));
});

test("gates total token regressions (including instructions) and per-tool bloat", () => {
  const bloatedAfter = [
    {
      ...BASE_TOOLS[0],
      description: "Fetch an invoice by ID. " + "Detailed documentation text. ".repeat(25),
    },
    BASE_TOOLS[1],
  ];

  const report = diffMcp(
    { tools: BASE_TOOLS, instructions: "Short server guide." },
    { tools: bloatedAfter, instructions: "Short server guide. " + "Extra system prompt rules. ".repeat(20) },
    { maxTokenDelta: 100, maxToolDelta: 50 }
  );
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((f) => f.rule === "token-regression" && f.level === "error"));
  assert.ok(report.findings.some((f) => f.rule === "tool-token-bloat" && f.level === "warning"));
  assert.ok(report.tokens.deltaTokens > 100);
  assert.ok(report.tokens.afterInstrTokens > report.tokens.beforeInstrTokens);
});

test("safe additive changes pass with zero errors and render Markdown + GitHub annotations", () => {
  const after = [
    {
      ...BASE_TOOLS[0],
      inputSchema: {
        ...BASE_TOOLS[0].inputSchema,
        properties: {
          invoice_id: { type: "string" },
          format: { type: "string", enum: ["json", "pdf", "csv"] }, // expanded
          include_lines: { type: "boolean" }, // optional param added
        },
      },
    },
    BASE_TOOLS[1],
    {
      name: "list_invoices",
      description: "List recent invoices.",
      inputSchema: { type: "object", properties: { limit: { type: "integer" } } },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ];

  const report = diffMcp({ tools: BASE_TOOLS }, { tools: after }, { maxTokenDelta: 200 });
  assert.equal(report.ok, true);
  assert.equal(report.summary.errors, 0);
  assert.ok(report.info.length >= 3);

  const md = formatMarkdown(report);
  assert.match(md, /### MCP Schema & Token Diff — PASS/);
  assert.match(md, /`list_invoices`/);

  const gha = formatGithubAnnotations(report);
  assert.equal(gha.length, 0);
});

test("loadSnapshot compares baseline JSON against live HTTP MCP server", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-diff-"));
  const basePath = join(dir, "baseline.json");
  await writeFile(basePath, JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: BASE_TOOLS } }));

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [BASE_TOOLS[0]] } }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const [before, after] = await Promise.all([
      loadSnapshot(basePath),
      loadSnapshot(`http://127.0.0.1:${port}/mcp`),
    ]);
    const report = diffMcp(before, after);
    assert.equal(report.ok, false);
    assert.ok(report.findings.some((f) => f.rule === "tool-removed" && f.tool === "echo_uppercase"));
    const gha = formatGithubAnnotations(report);
    assert.ok(gha.some((l) => l.startsWith("::error title=mcp-diff (breaking/tool-removed)::")));
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
