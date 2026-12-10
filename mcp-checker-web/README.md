# MCP Schema & Token Budget Checker (Browser)

Zero-install, single-file HTML checker for MCP `tools/list` schemas and context-token budgets. 100% client-side — nothing leaves your browser.

## What it checks (exact parity with `mcp-ci` v1.1)
- **13 `mcp-lint` v1.3 schema & annotation rules:** tool naming, duplicates, short/near-duplicate descriptions, missing/contradictory annotations, write-verb tools mislabeled as `readOnlyHint: true`, invalid JSON Schema types, missing `required` properties, empty enums, and untyped arrays.
- **`mcp-budget` v1.2 context-token estimator:** per-tool breakdown (`desc` vs `inputSchema`), `+10%` worst-case margin, `initialize.result.instructions` overhead, `tools/call` response payload budgets, 20-turn session projection, and $/1,000-session estimate.
- **One-click exports:** Copy a GitHub PR Markdown report or the matching `mcp-ci` CLI command.

## Run locally or host on GitHub Pages
- **Local:** open `mcp-checker-web/index.html` directly in any browser (no Node, no bundler, no network calls).
- **GitHub Pages:** copy `index.html` into `docs/` or repo root and enable Pages.

## Verify parity tests
```bash
node --test mcp-checker-web/checker.test.mjs
```
