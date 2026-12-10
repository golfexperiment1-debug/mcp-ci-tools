# mcp-gate

20-line client-side policy (Node 20+, MIT) that turns MCP tool annotations into `auto` / `confirm` / `confirm_every_call`. It applies the spec defaults (`destructiveHint: true`, `openWorldHint: true`), ignores non-boolean hints, and never auto-runs tools from an untrusted server.

```bash
node --test gate.test.mjs   # 5/5 passing
```

Write-up: https://dev.to/atlaszmain/mcp-tool-annotations-explained-readonlyhint-destructivehint-idempotenthint-and-openworldhint-33i3
