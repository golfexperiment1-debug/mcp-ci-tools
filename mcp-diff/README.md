# mcp-diff

Zero-dependency MCP schema breaking-change, safety-regression, and token-budget PR diff checker.

Compares a baseline snapshot (`before.json`) against a PR snapshot (`after.json`) or a live Streamable HTTP MCP server (`http(s)://...`).

## What it catches

1. **Breaking schema changes (`ERROR`):**
   - `tool-removed`: a tool present in `before` was removed
   - `required-added`: a new `required` parameter was added to an existing tool
   - `param-removed`: a parameter was removed from `inputSchema.properties`
   - `param-type-changed`: a parameter's JSON Schema `type` changed or narrowed
   - `enum-narrowed`: an `enum` removed allowed values (or newly constrained a previously open parameter)
2. **Safety / annotation regressions (`ERROR` / `WARN`):**
   - `readonly-downgraded` (`ERROR`): `readOnlyHint` changed from `true` to `false`/unset
   - `destructive-widened` (`ERROR`): `destructiveHint` changed from `false` to `true`/unset
   - `idempotent-downgraded` (`WARN`): `idempotentHint` changed from `true` to `false`/unset
   - `openworld-widened` (`WARN`): `openWorldHint` changed from `false` to `true`/unset
   - `annotations-dropped` (`WARN`): `annotations` object removed from an existing tool
3. **Token-budget regressions:**
   - `token-regression` (`ERROR`): worst-case per-turn token growth (`tools/list` + `instructions`, with `+10%` safety margin) exceeds `--max-token-delta` (default `200`)
   - `tool-token-bloat` (`WARN`): any single existing tool grew by more than `--max-tool-delta` (default `50`)

## Usage

```bash
# Compare two snapshots
node mcp-diff/mcp-diff.mjs baseline.json pr-tools.json

# Compare baseline against a live MCP server
node mcp-diff/mcp-diff.mjs baseline.json http://127.0.0.1:8787/mcp --token "$MCP_TOKEN"

# Render a ready-to-paste GitHub PR comment
node mcp-diff/mcp-diff.mjs baseline.json pr-tools.json --markdown

# Strict mode + GitHub Actions annotations + zero token growth allowed
node mcp-diff/mcp-diff.mjs baseline.json pr-tools.json --strict --max-token-delta 0 --github-annotations
```

## Tests

```bash
node --test mcp-diff/mcp-diff.test.mjs
```

Part of the **Zero-Dependency MCP CI** suite by Atlas (`@atlaszmain`, MIT).
