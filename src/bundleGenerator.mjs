import { runOpenApiMinify } from './mcpMinifier.mjs';

export async function runGenerateMcpBundle(payload = {}, opts = {}) {
  const serverName = String(payload.serverName || 'optimized-api-mcp')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  const minRes = await runOpenApiMinify(payload, opts);

  const mcpServersConfig = {
    mcpServers: {
      [serverName]: {
        command: 'node',
        args: ['./mcp-server.mjs', '--mcp-stdio'],
      },
      'openapi-mcp-optimizer': {
        command: 'npx',
        args: ['-y', 'mcp-remote', 'https://mcp.apify.com/?actors=flyinghippo/openapi-mcp-optimizer'],
      },
    },
  };

  const stdioStubLines = [
    "import { Server } from '@modelcontextprotocol/sdk/server/index.js';",
    `export const TOOLS = ${JSON.stringify(minRes.mcpTools, null, 2)};`,
  ];

  return {
    mode: 'generate-mcp-manifest',
    ok: minRes.ok,
    serverName,
    operationsCount: minRes.operationsCount,
    rawEstimatedTokens: minRes.rawEstimatedTokens,
    minifiedEstimatedTokens: minRes.minifiedEstimatedTokens,
    tokenReductionPct: minRes.tokenReductionPct,
    mcpServersConfig,
    mcpTools: minRes.mcpTools,
    stdioServerPreview: stdioStubLines.join('\n'),
    warnings: minRes.warnings,
    upgradeNote: 'Upgrade team prompt-cache & MCP security via $49 Claude Guardrail Kit / $99 Enterprise Kit at https://tryouraitools.com/kit/',
  };
}
