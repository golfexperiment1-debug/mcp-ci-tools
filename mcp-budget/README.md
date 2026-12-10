# mcp-budget

Zero-dependency context-token budget and bloat analyzer for Model Context Protocol (MCP) servers.

Every tool your MCP server returns from `tools/list` is injected into the LLM's system prompt on **every turn**. `mcp-budget` estimates your server's per-turn token footprint, ranks tools from heaviest to lightest, flags the most common sources of schema bloat, and fails CI when the whole server (or a projected session) crosses your token budget. Every gate uses a worst-case figure (estimate +10%) so borderline servers can't pass on rounding.

## Usage

```bash
# Analyze a saved tools/list JSON file
node mcp-budget.mjs example-bloated-tools.json

# Analyze a live Streamable HTTP MCP server (JSON or SSE)
node mcp-budget.mjs http://localhost:8787/mcp --token YOUR_KEY

# Fail CI if total schema exceeds 1500 tokens/turn
node mcp-budget.mjs http://localhost:8787/mcp --max-tokens 1500 --max-tool-tokens 250

# Machine-readable JSON output
node mcp-budget.mjs example-bloated-tools.json --json
```

## Flags

| Flag | Default | Meaning |
|---|---|---|
| `--token KEY` | `$MCP_TOKEN` | Bearer token for authenticated Streamable HTTP endpoints |
| `--max-tokens N` | `2000` | Server-total per-turn budget (worst case); exits `1` if exceeded |
| `--max-session-tokens N` | off | Budget for the `--turns` session projection (worst case); exits `1` if exceeded |
| `--margin F` | `0.1` | Estimator safety margin; worst case = estimate × (1 + F) |
| `--max-tool-tokens N` | `300` | Per-tool finding threshold (worst case) |
| `--fail-on-findings` | off | Also exit `1` on any per-tool finding |
| `--turns N` | `20` | Turns per agent session for overhead estimate |
| `--price-per-m N` | `3` | Input USD per 1M tokens for cost-per-1,000-sessions estimate |
| `--json` | off | Print structured JSON report |

## What it flags

1. **Per-tool token ceiling** (worst case `> --max-tool-tokens`), noting when the weight is mostly `inputSchema`
2. **Verbose descriptions** (`> 300` characters)
3. **Giant enums** (`> 20` values inlined into every turn)
4. **Redundant `title` fields** duplicating the property key
5. **Deeply nested schemas** (nesting depth `> 4`)

Token counts use a fast zero-dependency JSON estimate (`~3.7` chars/token), accurate within ~10% of `cl100k_base`/`o200k_base` for JSON schemas.

## Tests

```bash
node --test mcp-budget.test.mjs   # 6/6 passing
```

## Related

- Want a lean, authenticated Streamable HTTP MCP starter kit? [MCP LaunchKit ($29, 30% off with `MCPCI`)](https://fieldnote45.gumroad.com/l/jxzzow/MCPCI).
- License: MIT
