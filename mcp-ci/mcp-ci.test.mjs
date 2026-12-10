import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runMcpCi, formatGithubAnnotations, formatReport } from "./mcp-ci.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "mcp-ci.mjs");

const CLEAN_TOOLS = [
  {
    name: "get_status",
    description: "Return the current service health and plan quota for the caller.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        verbose: { type: "boolean", description: "Include per-region latency stats." },
      },
    },
  },
];

function startMockMcpServer(tools, { badCallResult = false, instructions = "", callText = "ok" } = {}) {
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body || "{}");
      if (msg.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Mcp-Session-Id", "sess-test-1");
      if (msg.method === "initialize") {
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { protocolVersion: "2025-06-18", serverInfo: { name: "mock-mcp", version: "1.0.0" }, capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) },
        }));
      } else if (msg.method === "tools/list") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools } }));
      } else if (msg.method === "tools/call") {
        const known = tools.find((t) => t.name === msg.params?.name);
        if (!known) {
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool" } }));
        } else if (badCallResult) {
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: "not-an-array" } }));
        } else {
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: callText }] } }));
        }
      } else {
        res.writeHead(400).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }));
      }
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      resolve({ url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise((r) => srv.close(r)) });
    });
  });
}

test("static file mode passes clean tools and skips smoke", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ci-"));
  try {
    const file = join(dir, "tools.json");
    writeFileSync(file, JSON.stringify({ tools: CLEAN_TOOLS }));
    const report = await runMcpCi(file);
    assert.equal(report.ok, true);
    assert.equal(report.mode, "file");
    assert.equal(report.stages.smoke.status, "skip");
    assert.equal(report.stages.lint.status, "pass");
    assert.equal(report.stages.budget.status, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("static file mode fails on lint errors and budget violations", async () => {
  const badLint = await runMcpCi(join(__dirname, "../mcp-lint/example-bad-tools.json"));
  assert.equal(badLint.ok, false);
  assert.ok(badLint.summary.failedStages.includes("lint"));

  const bloated = await runMcpCi(join(__dirname, "../mcp-budget/example-bloated-tools.json"), { maxTokens: 400 });
  assert.equal(bloated.ok, false);
  assert.ok(bloated.summary.failedStages.includes("budget"));
});

test("--strict fails on lint warnings even when errors === 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ci-"));
  try {
    const file = join(dir, "warn.json");
    writeFileSync(file, JSON.stringify([{
      name: "ping_service",
      description: "Ping the service and return latency in milliseconds.",
      inputSchema: { type: "object", properties: {} }, // missing annotations -> warning
    }]));
    const lenient = await runMcpCi(file, { strict: false });
    assert.equal(lenient.ok, true);
    assert.ok(lenient.stages.lint.warnings > 0);

    const strict = await runMcpCi(file, { strict: true });
    assert.equal(strict.ok, false);
    assert.deepEqual(strict.summary.failedStages, ["lint"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live mode passes all 3 stages against a healthy Streamable HTTP MCP server", async () => {
  const srv = await startMockMcpServer(CLEAN_TOOLS);
  try {
    const report = await runMcpCi(srv.url);
    assert.equal(report.ok, true);
    assert.equal(report.mode, "live");
    assert.equal(report.stages.smoke.status, "pass");
    assert.equal(report.stages.lint.status, "pass");
    assert.equal(report.stages.budget.status, "pass");
    assert.match(formatReport(report), /MCP CI: PASS/);
  } finally {
    await srv.close();
  }
});

test("live mode surfaces smoke + budget failures and emits GitHub Actions annotations", async () => {
  const srv = await startMockMcpServer(CLEAN_TOOLS, { badCallResult: true });
  try {
    const report = await runMcpCi(srv.url, { maxTokens: 20 });
    assert.equal(report.ok, false);
    assert.deepEqual(report.summary.failedStages, ["smoke", "budget"]);
    const ann = formatGithubAnnotations(report);
    assert.ok(ann.some((l) => l.startsWith("::error title=mcp-ci (smoke)::")));
    assert.ok(ann.some((l) => l.startsWith("::error title=mcp-ci (budget)::")));
  } finally {
    await srv.close();
  }
});

test("CLI outputs valid JSON and sets exit code 0 / 1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-ci-"));
  try {
    const file = join(dir, "tools.json");
    writeFileSync(file, JSON.stringify(CLEAN_TOOLS));
    const stdout = execFileSync("node", [CLI, file, "--json"], { encoding: "utf8" });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);

    let failedCode = 0;
    try {
      execFileSync("node", [CLI, file, "--max-tokens", "10", "--json"], { encoding: "utf8" });
    } catch (err) {
      failedCode = err.status;
      const errJson = JSON.parse(err.stdout);
      assert.equal(errJson.ok, false);
    }
    assert.equal(failedCode, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live mode counts initialize instructions and fails on oversized tools/call responses", async () => {
  const srv = await startMockMcpServer(CLEAN_TOOLS, {
    instructions: "Follow strict pagination rules on every call. ".repeat(30),
    callText: "row-payload-".repeat(600),
  });
  try {
    const report = await runMcpCi(srv.url, { maxTokens: 2000, maxResponseTokens: 1500 });
    assert.equal(report.ok, false);
    assert.deepEqual(report.summary.failedStages, ["budget"]);
    assert.ok(report.stages.budget.instructionsTokens > 200);
    assert.equal(report.stages.budget.responses.length, 1);
    assert.equal(report.stages.budget.responses[0].overBudget, true);
    const out = formatReport(report, { githubAnnotations: true });
    assert.match(out, /incl\. ~\d+ instructions/);
    assert.match(out, /RESP\s+get_status:/);
    assert.match(out, /::error title=mcp-ci \(budget\)::tools\/call "get_status" response/);
  } finally {
    await srv.close();
  }
});
