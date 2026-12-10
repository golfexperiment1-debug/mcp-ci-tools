import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { lintTools as cliLintTools } from "../mcp-lint/mcp-lint.mjs";
import { analyzeBudget as cliAnalyzeBudget } from "../mcp-budget/mcp-budget.mjs";

async function loadBrowserEngine() {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const match = html.match(/<script id="mcp-checker-engine">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain #mcp-checker-engine script block");
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox);
  assert.ok(sandbox.McpChecker, "McpChecker must be attached to window");
  return sandbox.McpChecker;
}

const CLEAN_LAUNCHKIT = {
  jsonrpc: "2.0",
  id: 1,
  result: {
    tools: [
      {
        name: "echo_uppercase",
        description: "Example paid MCP tool: transforms text to uppercase with metadata.",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string", description: "Input text to transform" } },
          required: ["text"],
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: "account_status",
        description: "Returns the authenticated caller's plan tier and rate limit.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
    ],
  },
};

const BLOATED_SAMPLE = {
  instructions: "Use these tools to manage customer invoices and refunds.",
  tools: [
    {
      name: "refund_invoice",
      description: "Issues a full or partial refund for an existing customer invoice in Stripe and updates the ledger.",
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: {
        type: "object",
        properties: {
          invoice_id: { type: "string", title: "Invoice ID", description: "Stripe invoice identifier" },
          currency: {
            type: "string",
            description: "ISO currency code",
            enum: Array.from({ length: 25 }, (_, i) => `C${i}`),
          },
        },
        required: ["invoice_id", "customer_id"],
      },
    },
  ],
  responses: [{ name: "refund_invoice", content: [{ type: "text", text: "row ".repeat(1800) }] }],
};

test("browser engine matches CLI mcp-lint v1.3 and mcp-budget v1.2 on clean LaunchKit payload", async () => {
  const engine = await loadBrowserEngine();
  const res = engine.evaluate(JSON.stringify(CLEAN_LAUNCHKIT), { strict: true });
  assert.equal(res.ok, true);
  assert.equal(res.lint.errors, 0);
  assert.equal(res.lint.warnings, 0);
  assert.equal(res.budget.totalTokens, 138);
  assert.equal(res.budget.worstCaseTotalTokens, 152);

  // Strict parity with CLI modules (normalize cross-realm vm prototypes)
  assert.deepEqual(JSON.parse(JSON.stringify(res.lint.issues)), cliLintTools(CLEAN_LAUNCHKIT.result.tools));
  const cliBudget = cliAnalyzeBudget(CLEAN_LAUNCHKIT.result.tools);
  assert.equal(res.budget.totalTokens, cliBudget.totalTokens);
  assert.equal(res.budget.worstCaseTotalTokens, cliBudget.worstCaseTotalTokens);
});

test("browser engine catches mislabeled readOnlyHint, missing required prop, enum bloat, and oversized response", async () => {
  const engine = await loadBrowserEngine();
  const res = engine.evaluate(JSON.stringify(BLOATED_SAMPLE), { strict: true });
  assert.equal(res.ok, false);
  assert.equal(res.lint.errors, 1);
  assert.ok(res.lint.issues.some((i) => /readOnlyHint is true.*refund_invoice/.test(i.msg)));
  assert.ok(res.lint.issues.some((i) => /customer_id/.test(i.msg)));
  assert.equal(res.budget.overBudget, true);
  assert.ok(res.budget.failures.some((f) => /response/.test(f)));
  assert.ok(res.budget.instructionsTokens > 0);

  // Strict parity with CLI modules (normalize cross-realm vm prototypes)
  assert.deepEqual(JSON.parse(JSON.stringify(res.lint.issues)), cliLintTools(BLOATED_SAMPLE.tools));
  const cliBudget = cliAnalyzeBudget(BLOATED_SAMPLE.tools, {
    instructions: BLOATED_SAMPLE.instructions,
    responses: BLOATED_SAMPLE.responses,
  });
  assert.equal(res.budget.totalTokens, cliBudget.totalTokens);
  assert.equal(res.budget.overBudget, cliBudget.overBudget);
});

test("parseInput accepts plain tool arrays and formatMarkdown outputs valid table", async () => {
  const engine = await loadBrowserEngine();
  const res = engine.evaluate(JSON.stringify(CLEAN_LAUNCHKIT.result.tools), { instructions: "Be brief." });
  assert.equal(res.ok, true);
  assert.ok(res.budget.instructionsTokens > 0);
  const md = engine.formatMarkdown(res);
  assert.match(md, /MCP Schema & Token Budget Check — PASS/);
  assert.match(md, /\| `echo_uppercase` \|/);
});
