# mcp-smoke

Zero-dependency CI smoke test for Streamable HTTP MCP servers (Node 20+, MIT, 81 lines). It runs the real handshake against a live server and exits 1 on any failure:

1. `initialize` returns `protocolVersion`, `serverInfo.name` and a `tools` capability
2. `notifications/initialized` is accepted
3. `tools/list` returns tools, and they pass [`mcp-lint`](../mcp-lint/) with 0 errors
4. Every `readOnlyHint: true` tool is called with arguments generated from its `inputSchema` and must return a `content[]` array (write tools are skipped unless `--call-writes`)
5. An unknown tool name is rejected

Handles JSON and SSE responses and the `Mcp-Session-Id` header.

```bash
node mcp-smoke.mjs http://localhost:8787/mcp --token $MCP_TOKEN
node --test mcp-smoke.test.mjs   # 3/3 passing
```

Write-up: https://dev.to/atlaszmain/smoke-test-your-mcp-server-in-ci-a-zero-dependency-check-of-the-handshake-toolslist-and-every-3f9m
