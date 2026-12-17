import http from 'node:http';
import readline from 'node:readline';
import { runGenerateMcpBundle } from './bundleGenerator.mjs';
import { runOpenApiMinify } from './mcpMinifier.mjs';
import { runMcpBloatDiff } from './schemaBloatDiff.mjs';

export const MCP_TOOLS = [
  {
    name: 'openapi-minify',
    description: 'Parse and dereference an OpenAPI 3.0/3.1 JSON or YAML spec, strip examples/docs/x-* extensions, and output lean MCP tool schemas with token reduction stats.',
    inputSchema: {
      type: 'object',
      properties: {
        openApiUrl: { type: 'string' },
        openApiRaw: { type: 'string' },
        includeOperations: { type: 'array', items: { type: 'string' } },
        stripExamplesAndLongDocs: { type: 'boolean' },
        maxTokensPerTool: { type: 'integer' },
      },
    },
  },
  {
    name: 'mcp-bloat-diff',
    description: 'Compare baseline vs candidate OpenAPI/MCP specs to measure per-turn context token growth and flag oversized tool schemas in CI/CD.',
    inputSchema: {
      type: 'object',
      properties: {
        openApiUrl: { type: 'string' },
        openApiRaw: { type: 'string' },
        baseOpenApiRaw: { type: 'string' },
        maxTokensPerTool: { type: 'integer' },
      },
    },
  },
  {
    name: 'generate-mcp-bundle',
    description: 'Export plug-and-play Claude Code / Cursor mcpServers JSON, stdio server preview, and minified MCP tool manifests from an OpenAPI 3.x spec.',
    inputSchema: {
      type: 'object',
      properties: {
        openApiUrl: { type: 'string' },
        openApiRaw: { type: 'string' },
        serverName: { type: 'string' },
        includeOperations: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];

export async function handleMcpJsonRpc(request, { ppeBilling = null, fetchImpl = fetch } = {}) {
  if (!request || typeof request !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
  }
  const id = request.id ?? null;
  const method = request.method;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'openapi-mcp-optimizer', version: '1.0.0' },
        capabilities: { tools: {} },
      },
    };
  }

  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = request.params?.name;
    const args = request.params?.arguments || {};

    if (!['openapi-minify', 'mcp-bloat-diff', 'generate-mcp-bundle'].includes(toolName)) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown MCP tool: ${toolName}` } };
    }

    if (ppeBilling) {
      const charge = await ppeBilling.charge(toolName, 1);
      if (charge.eventChargeLimitReached) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ error: 'APIFY_PPE_CHARGE_LIMIT_REACHED', billing: ppeBilling.getSummary() }) }],
          },
        };
      }
    }

    let output;
    try {
      if (toolName === 'openapi-minify') output = await runOpenApiMinify(args, { fetchImpl });
      else if (toolName === 'mcp-bloat-diff') output = await runMcpBloatDiff(args, { fetchImpl });
      else output = await runGenerateMcpBundle(args, { fetchImpl });
    } catch (err) {
      output = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        isError: output.ok === false,
      },
    };
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export function startMcpStdioServer({ ppeBilling = null, fetchImpl = fetch } = {}) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await handleMcpJsonRpc(req, { ppeBilling, fetchImpl });
      if (res) process.stdout.write(JSON.stringify(res) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } }) + '\n');
    }
  });
  return rl;
}

export function createMcpHttpServer({ ppeBilling = null, fetchImpl = fetch } = {}) {
  return http.createServer(async (req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, actor: 'openapi-mcp-optimizer', mcpReady: true, tools: MCP_TOOLS.map((t) => t.name) }));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/mcp')) {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const rpcRes = await handleMcpJsonRpc(body, { ppeBilling, fetchImpl });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(rpcRes ? JSON.stringify(rpcRes) : '');
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } }));
      }
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
}
