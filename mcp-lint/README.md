# mcp-lint

Zero-dependency, single-file linter for MCP tool definitions (Node 20+, MIT).

```bash
node mcp-lint.mjs tools.json                              # JSON array or tools/list result
node mcp-lint.mjs http://127.0.0.1:8787/mcp --token KEY   # live Streamable HTTP server
node --test mcp-lint.test.mjs                             # 5/5 passing (v1.2, 12 checks)
```

It exits with code 1 if there are any errors, so it can gate CI. Write-up: https://dev.to/atlaszmain/your-mcp-tools-are-probably-invisible-to-the-model-a-zero-dependency-linter-8-checks-75-lines-28h7

Annotation rules (v1.2) are explained at https://dev.to/atlaszmain/mcp-tool-annotations-explained-readonlyhint-destructivehint-idempotenthint-and-openworldhint-33i3
