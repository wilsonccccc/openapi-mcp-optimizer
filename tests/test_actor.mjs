import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runGenerateMcpBundle } from '../src/bundleGenerator.mjs';
import { runOptimizerActor } from '../src/main.mjs';
import { runOpenApiMinify } from '../src/mcpMinifier.mjs';
import { handleMcpJsonRpc } from '../src/mcpServer.mjs';
import { fetchOpenApiTextSafe } from '../src/openApiParser.mjs';
import { createPpeBilling } from '../src/ppeBilling.mjs';
import { runMcpBloatDiff } from '../src/schemaBloatDiff.mjs';

const BLOATED_YAML = `openapi: 3.1.0
info:
  title: Billing Engine API
  version: 2.0.0
  x-internal-owner: billing-team
components:
  schemas:
    InvoiceInput:
      type: object
      required: [customerId, amountCents]
      properties:
        customerId:
          type: string
          description: "The canonical globally unique customer identifier assigned across all regional ledgers and billing subsystems for multi-tenant reconciliation workflows."
          example: "cus_99182736451234"
          x-custom-ui: hidden
        amountCents:
          type: integer
          example: 49900
paths:
  /v1/orders:
    get:
      operationId: listOrders
      summary: List orders
      description: "Returns a paginated array of customer orders including historical tax adjustments and itemized line records across fulfillment centers."
      parameters:
        - name: limit
          in: query
          schema:
            type: integer
            example: 25
  /v1/invoices:
    post:
      operationId: postInvoice
      summary: Create invoice
      externalDocs:
        url: https://example.com/docs/invoices
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/InvoiceInput'
`;

test('openapi-minify dereferences $ref YAML, strips bloat, reduces tokens > 45%, and flags missing maxLength', async () => {
  const res = await runOpenApiMinify({
    openApiRaw: BLOATED_YAML,
    stripExamplesAndLongDocs: true,
    maxTokensPerTool: 250,
  });
  assert.equal(res.ok, true);
  assert.equal(res.operationsCount, 2);
  assert.ok(res.tokenReductionPct > 45, `Expected >45% reduction, got ${res.tokenReductionPct}%`);
  const postInv = res.mcpTools.find((t) => t.name === 'postInvoice');
  assert.ok(postInv.inputSchema.properties.customerId);
  assert.equal(postInv.inputSchema.properties.customerId.example, undefined);
  assert.ok(res.warnings.some((w) => w.includes('missing maxLength/enum constraints')));
});

test('SSRF guard blocks http:// and loopback/private IP openApiUrl targets', async () => {
  await assert.rejects(() => fetchOpenApiTextSafe('http://example.com/openapi.json'), /https:\/\//);
  await assert.rejects(() => fetchOpenApiTextSafe('https://127.0.0.1/openapi.json'), /SSRF guard/);
  await assert.rejects(() => fetchOpenApiTextSafe('https://169.254.169.254/latest/meta-data/'), /SSRF guard/);
});

test('mcp-bloat-diff detects added tools and token growth accurately', async () => {
  const baseYaml = `openapi: 3.1.0\ninfo:\n  title: Base\n  version: 1.0.0\npaths:\n  /v1/orders:\n    get:\n      operationId: listOrders\n      summary: List orders\n`;
  const res = await runMcpBloatDiff({
    baseOpenApiRaw: baseYaml,
    openApiRaw: BLOATED_YAML,
  });
  assert.equal(res.verdict, 'BLOAT_WARNING');
  assert.equal(res.addedTools.length, 1);
  assert.equal(res.addedTools[0].name, 'postInvoice');
  assert.ok(res.deltaTokens > 0);
});

test('generate-mcp-bundle emits flyinghippo mcpServers config and stdio preview', async () => {
  const res = await runGenerateMcpBundle({
    openApiRaw: BLOATED_YAML,
    includeOperations: ['GET /v1/orders'],
    serverName: 'orders-api',
  });
  assert.equal(res.ok, true);
  assert.equal(res.operationsCount, 1);
  assert.ok(res.mcpServersConfig.mcpServers['orders-api']);
  assert.ok(JSON.stringify(res.mcpServersConfig).includes('flyinghippo/openapi-mcp-optimizer'));
});

test('PPE Actor.charge() & eventChargeLimitReached halts batch runs and MCP JSON-RPC bills tool calls', async () => {
  const calls = [];
  const mockSdk = {
    async init() {},
    async pushData() {},
    async setValue() {},
    async exit() {},
    async charge({ eventName, count }) {
      calls.push(eventName);
      if (eventName === 'mcp-bloat-diff') {
        return { eventChargeLimitReached: true, chargedCount: 1 };
      }
      return { eventChargeLimitReached: false, chargedCount: count };
    },
  };

  const tmpStorage = fs.mkdtempSync(path.resolve('.tmp-test-oapi-'));
  try {
    const out = await runOptimizerActor({
      storageDir: tmpStorage,
      actorSdk: mockSdk,
      input: { mode: 'batch_all', openApiRaw: BLOATED_YAML },
    });
    assert.deepEqual(calls, ['actor-start', 'openapi-minify', 'mcp-bloat-diff']);
    assert.equal(out.results.length, 1);
    assert.equal(out.ppeSummary.haltedByChargeLimit, true);
    assert.equal(out.ppeSummary.totalEstimatedUsd, 0.0075);
  } finally {
    fs.rmSync(tmpStorage, { recursive: true, force: true });
  }

  const mcpBilled = [];
  const billing = createPpeBilling({
    actorSdk: {
      async charge({ eventName, count }) {
        mcpBilled.push(eventName);
        return { eventChargeLimitReached: false, chargedCount: count };
      },
    },
  });
  const listRes = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { ppeBilling: billing });
  assert.deepEqual(listRes.result.tools.map((t) => t.name), ['openapi-minify', 'mcp-bloat-diff', 'generate-mcp-bundle']);

  const callRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'openapi-minify', arguments: { openApiRaw: BLOATED_YAML } },
  }, { ppeBilling: billing });
  const parsed = JSON.parse(callRes.result.content[0].text);
  assert.equal(parsed.ok, true);
  assert.deepEqual(mcpBilled, ['openapi-minify']);
});
