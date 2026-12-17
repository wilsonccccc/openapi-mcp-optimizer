import { derefNode, loadOpenApiDocument } from './openApiParser.mjs';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const DROP_KEYS = new Set(['example', 'examples', 'externalDocs', 'xml', 'readOnly', 'writeOnly', 'deprecated', 'title', 'nullable']);

export function estimateTokens(val) {
  const s = typeof val === 'string' ? val : JSON.stringify(val);
  return Math.ceil(s.length / 4);
}

function cleanText(txt, maxLen = 140) {
  const norm = String(txt || '').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  return norm.length > maxLen ? norm.slice(0, maxLen - 3).trimEnd() + '...' : norm;
}

function compactSchema(node, { stripExamplesAndLongDocs = true, warnings = [], opName = '' } = {}) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => compactSchema(item, { stripExamplesAndLongDocs, warnings, opName }));
  }

  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (stripExamplesAndLongDocs && (DROP_KEYS.has(k) || k.startsWith('x-'))) continue;
    if (k === 'description' && stripExamplesAndLongDocs) {
      const shortDesc = cleanText(v, 96);
      if (shortDesc) out.description = shortDesc;
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const nextProps = {};
      for (const [pName, pSchema] of Object.entries(v)) {
        const cleaned = compactSchema(pSchema, { stripExamplesAndLongDocs, warnings, opName });
        if (
          cleaned?.type === 'string' &&
          cleaned.maxLength === undefined &&
          cleaned.enum === undefined &&
          cleaned.format === undefined
        ) {
          warnings.push(`Op ${opName} field "${pName}" missing maxLength/enum constraints`);
        }
        nextProps[pName] = cleaned;
      }
      out.properties = nextProps;
      continue;
    }
    out[k] = compactSchema(v, { stripExamplesAndLongDocs, warnings, opName });
  }
  return out;
}

function makeToolName(method, routePath, op) {
  if (op?.operationId && typeof op.operationId === 'string') {
    return op.operationId.replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  const cleanPath = routePath
    .replace(/^\/+/, '')
    .replace(/\{([^}]+)\}/g, 'by_$1')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${method}_${cleanPath || 'root'}`;
}

export function minifyParsedOpenApi(doc, rawText, payload = {}) {
  const stripExamplesAndLongDocs = payload.stripExamplesAndLongDocs !== false;
  const maxTokensPerTool = Math.max(50, Math.min(2000, Number(payload.maxTokensPerTool) || 250));
  const includeFilter = Array.isArray(payload.includeOperations) && payload.includeOperations.length > 0
    ? new Set(payload.includeOperations.map((s) => String(s).trim().toUpperCase()))
    : null;

  const warnings = [];
  const mcpTools = [];
  const pathsObj = doc.paths && typeof doc.paths === 'object' ? doc.paths : {};

  for (const [routePath, pathItem] of Object.entries(pathsObj)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const [method, rawOp] of Object.entries(pathItem)) {
      const mLower = method.toLowerCase();
      if (!HTTP_METHODS.has(mLower) || !rawOp || typeof rawOp !== 'object') continue;

      const opKey = `${mLower.toUpperCase()} ${routePath}`.toUpperCase();
      const opIdUpper = String(rawOp.operationId || '').trim().toUpperCase();
      if (includeFilter && !includeFilter.has(opKey) && (!opIdUpper || !includeFilter.has(opIdUpper))) {
        continue;
      }

      const opName = makeToolName(mLower, routePath, rawOp);
      const allParams = [...sharedParams, ...(Array.isArray(rawOp.parameters) ? rawOp.parameters : [])]
        .map((p) => derefNode(doc, p));

      const properties = {};
      const required = [];

      for (const param of allParams) {
        if (!param || !param.name) continue;
        const pSchema = compactSchema(param.schema || { type: 'string' }, { stripExamplesAndLongDocs, warnings, opName });
        if (!pSchema.description && param.description) {
          const shortP = cleanText(param.description, 80);
          if (shortP) pSchema.description = shortP;
        }
        properties[param.name] = pSchema;
        if (param.required) required.push(param.name);
      }

      if (rawOp.requestBody) {
        const rb = derefNode(doc, rawOp.requestBody);
        const jsonSchema = rb?.content?.['application/json']?.schema;
        if (jsonSchema) {
          const derefBody = compactSchema(derefNode(doc, jsonSchema), { stripExamplesAndLongDocs, warnings, opName });
          if (derefBody?.properties && typeof derefBody.properties === 'object') {
            for (const [bKey, bVal] of Object.entries(derefBody.properties)) {
              properties[bKey] = bVal;
            }
            if (Array.isArray(derefBody.required)) {
              for (const reqK of derefBody.required) {
                if (!required.includes(reqK)) required.push(reqK);
              }
            }
          } else {
            properties.body = derefBody;
            if (rb.required && !required.includes('body')) required.push('body');
          }
        }
      }

      const inputSchema = { type: 'object', properties };
      if (required.length > 0) inputSchema.required = required;

      const rawDesc = rawOp.summary || rawOp.description || `${mLower.toUpperCase()} ${routePath}`;
      const toolDef = {
        name: opName,
        description: stripExamplesAndLongDocs ? cleanText(rawDesc, 120) : String(rawDesc).trim(),
        inputSchema,
      };

      const toolTok = estimateTokens(toolDef);
      if (toolTok > maxTokensPerTool) {
        warnings.push(`Tool "${opName}" uses ~${toolTok} tokens (> maxTokensPerTool=${maxTokensPerTool}); consider splitting fields.`);
      }
      mcpTools.push(toolDef);
    }
  }

  const rawEstimatedTokens = estimateTokens(rawText);
  const minifiedEstimatedTokens = estimateTokens(mcpTools);
  const tokenReductionPct = rawEstimatedTokens > 0
    ? Math.round(((rawEstimatedTokens - minifiedEstimatedTokens) / rawEstimatedTokens) * 1000) / 10
    : 0;

  return {
    mode: 'minify-openapi',
    ok: mcpTools.length > 0,
    operationsCount: mcpTools.length,
    rawEstimatedTokens,
    minifiedEstimatedTokens,
    tokenReductionPct,
    mcpTools,
    warnings: [...new Set(warnings)],
    upgradeNote: 'Upgrade team prompt-cache & MCP security via $49 Claude Guardrail Kit / $99 Enterprise Kit at https://tryouraitools.com/kit/',
  };
}

export async function runOpenApiMinify(payload = {}, opts = {}) {
  const { rawText, doc } = await loadOpenApiDocument(payload, opts);
  return minifyParsedOpenApi(doc, rawText, payload);
}
