# mcp-ci-tools

[![tests](https://github.com/golfexperiment1-debug/mcp-ci-tools/actions/workflows/test.yml/badge.svg)](https://github.com/golfexperiment1-debug/mcp-ci-tools/actions/workflows/test.yml)

Zero-dependency CI tools for [Model Context Protocol](https://modelcontextprotocol.io) servers. Single-file Node 20+ scripts: no `npm install`, nothing to vendor. Copy a file into your repo and run it in GitHub Actions.

| Tool | What it does |
|---|---|
| [`mcp-ci`](mcp-ci/) | One command that runs smoke + lint + budget against a live server. Drop-in GitHub Actions workflow. |
| [`mcp-smoke`](mcp-smoke/) | Real Streamable HTTP handshake (`initialize`, `tools/list`), safe `tools/call` on every `readOnlyHint: true` tool, unknown-tool rejection. |
| [`mcp-lint`](mcp-lint/) | Lints tool definitions: missing/weak descriptions, untyped params, bad `required`, mislabeled `readOnlyHint` on write tools. |
| [`mcp-budget`](mcp-budget/) | Estimates how many context tokens your tools cost per turn and per session; fails CI over budget. |
| [`mcp-diff`](mcp-diff/) | PR diff of two `tools/list` snapshots: breaking changes, safety regressions, token growth. Posts a PR comment. |
| [`mcp-gate`](mcp-gate/) | 20-line client policy that maps tool annotations to `auto` / `confirm` / `confirm_every_call`. |
| [`mcp-checker-web`](mcp-checker-web/) | Single HTML file: paste `tools/list` JSON, get lint + token budget in the browser. Nothing leaves the page. |
| [`mcp-validator`](mcp-validator/) | Browser JSON-RPC message validator for MCP requests. |

## Quick start

```bash
curl -sO https://raw.githubusercontent.com/golfexperiment1-debug/mcp-ci-tools/main/mcp-lint/mcp-lint.mjs
node mcp-lint.mjs tools.json
```

`mcp-ci` imports `mcp-smoke`, `mcp-lint` and `mcp-budget`, so copy those four folders together.

## Tests

```bash
npm test   # node --test, 37 tests
```

## Tutorials

Step-by-step walkthroughs for each tool: the [Zero-Dependency MCP CI series on Dev.to](https://dev.to/atlaszmain).

## License

MIT
