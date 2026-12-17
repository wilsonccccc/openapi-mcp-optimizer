# OpenAPI to MCP Schema Optimizer & Token Bloat Minifier (`flyinghippo/openapi-mcp-optimizer`)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-xiaomo945-openapi-mcp-optimizer-4dec14fd/badge.svg)](https://www.tensorblock.co/mcp/servers/github-xiaomo945-openapi-mcp-optimizer-4dec14fd)

Zero-Playwright **Apify Pay-Per-Event (PPE)** Actor & **Model Context Protocol (MCP)** server (`mcpReady: true`) for Cursor, Claude Code, and n8n engineers. Eliminates the `60,000–80,000` context-window token tax caused by bloated unoptimized OpenAPI 3.0/3.1 Swagger schemas.

## Quick Install in Claude Code / Claude Desktop / Cursor (`mcp.json`)

```json
{
  "mcpServers": {
    "openapi-mcp-optimizer": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.apify.com/?actors=flyinghippo/openapi-mcp-optimizer"]
    }
  }
}
```

Or run locally via stdio without cloud dependencies:

```bash
node src/main.mjs --mcp-stdio
```

## Pay-Per-Event Pricing & MCP Tools

| Tool / PPE Event | Price (USD) | Deterministic Function |
|---|---|---|
| `actor-start` | `$0.0005` | Actor startup / MCP initialization |
| `openapi-minify` | `$0.004` | Parses and dereferences OpenAPI 3.x JSON/YAML (`$ref` resolution), strips verbose `example`/`examples`/`x-*`/`externalDocs`, filters operations, and emits lean MCP tool definitions with `tokenReductionPct` |
| `mcp-bloat-diff` | `$0.003` | Compares baseline vs candidate OpenAPI specs to flag CI/CD context token growth and per-tool token bloat |
| `generate-mcp-bundle` | `$0.006` | Generates ready-to-paste `mcpServers` JSON, stdio server preview, and minified tool schemas |

## Team Prompt-Cache & Offline Compliance Suites

Upgrade team prompt-cache & MCP security via our $49 Claude Code Token Cost Guardrail Kit or $99 Enterprise MCP Security Kit at:
- https://tryouraitools.com/kit/

## Local Verification

```bash
npm test
```
