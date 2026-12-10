# mcp-ci

One zero-dependency CLI that runs all three MCP CI gates in a single command (Node 20+, MIT):

1. **`mcp-smoke`** — live Streamable HTTP handshake (`initialize`, `notifications/initialized`, `tools/list`), safe `tools/call` on every `readOnlyHint: true` tool, and unknown-tool rejection.
2. **`mcp-lint`** — 12 schema and annotation checks (valid names, required fields in `properties`, JSON Schema types, near-duplicate descriptions, contradictory or missing tool annotations).
3. **`mcp-budget`** — per-turn and 20-turn session token budget with a configurable worst-case error margin (`+10%` default) and bloat findings.

## Usage

Live MCP server:
```bash
node mcp-ci/mcp-ci.mjs http://127.0.0.1:8787/mcp \
  --token "$MCP_TOKEN" \
  --strict \
  --max-tokens 2000 \
  --max-session-tokens 40000 \
  --github-annotations
```

Static `tools.json` snapshot (runs `lint` + `budget`, skips live `smoke`):
```bash
node mcp-ci/mcp-ci.mjs tools.json --max-tokens 2000 --json
```

## Flags

| Flag | Default | Description |
|---|---|---|
| `--token KEY` | `$MCP_TOKEN` | Bearer token for `Authorization` header |
| `--call-writes` | `false` | Also call tools without `readOnlyHint: true` during smoke |
| `--strict` | `false` | Fail CI on lint warnings, not only errors |
| `--max-tokens N` | `2000` | Max worst-case tokens/turn for all tools combined |
| `--max-tool-tokens N` | `300` | Per-tool worst-case token threshold for findings |
| `--max-session-tokens N` | none | Max worst-case tokens across a `--turns` session |
| `--margin F` | `0.1` | Worst-case estimator safety margin (`0.1` = `+10%`) |
| `--turns N` | `20` | Session length used for overhead projection |
| `--price-per-m N` | `3` | Input token price ($ per 1M) for cost estimate |
| `--fail-on-findings` | `false` | Fail CI if any per-tool bloat finding is reported |
| `--github-annotations` | `false` | Emit `::error::` / `::warning::` lines for GitHub Actions |
| `--json` | `false` | Print machine-readable JSON report |

## GitHub Actions

Copy `workflow.yml` to `.github/workflows/mcp-ci.yml`.

## Tests

```bash
node --test mcp-ci/mcp-ci.test.mjs
```
