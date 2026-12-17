import { estimateTokens, minifyParsedOpenApi } from './mcpMinifier.mjs';
import { loadOpenApiDocument, parseOpenApiSpecText } from './openApiParser.mjs';

export async function runMcpBloatDiff(payload = {}, opts = {}) {
  const maxTokensPerTool = Math.max(50, Math.min(2000, Number(payload.maxTokensPerTool) || 250));
  const { rawText: candRaw, doc: candDoc } = await loadOpenApiDocument(payload, opts);
  const baseRaw = typeof payload.baseOpenApiRaw === 'string' && payload.baseOpenApiRaw.trim()
    ? payload.baseOpenApiRaw
    : '';

  const candidate = minifyParsedOpenApi(candDoc, candRaw, { ...payload, stripExamplesAndLongDocs: false });
  const candLean = minifyParsedOpenApi(candDoc, candRaw, { ...payload, stripExamplesAndLongDocs: true });

  if (!baseRaw) {
    // Compare unstripped vs minified candidate when no explicit baseline spec is provided
    const deltaTokens = candidate.minifiedEstimatedTokens - candLean.minifiedEstimatedTokens;
    return {
      mode: 'mcp-bloat-diff',
      ok: true,
      operationsCount: candLean.operationsCount,
      baselineTokens: candidate.minifiedEstimatedTokens,
      candidateOptimizedTokens: candLean.minifiedEstimatedTokens,
      saveableTokensPerTurn: Math.max(0, deltaTokens),
      oversizedTools: candLean.mcpTools
        .map((t) => ({ name: t.name, tokens: estimateTokens(t) }))
        .filter((t) => t.tokens > maxTokensPerTool),
      warnings: candLean.warnings,
      upgradeNote: 'Upgrade team prompt-cache & MCP security via $49 Claude Guardrail Kit / $99 Enterprise Kit at https://tryouraitools.com/kit/',
    };
  }

  const baseDoc = parseOpenApiSpecText(baseRaw);
  const baseMin = minifyParsedOpenApi(baseDoc, baseRaw, { ...payload, stripExamplesAndLongDocs: true });

  const baseMap = new Map(baseMin.mcpTools.map((t) => [t.name, estimateTokens(t)]));
  const candMap = new Map(candLean.mcpTools.map((t) => [t.name, estimateTokens(t)]));

  const addedTools = [];
  const bloatedTools = [];
  for (const [name, tok] of candMap.entries()) {
    if (!baseMap.has(name)) {
      addedTools.push({ name, tokens: tok });
    } else if (tok > baseMap.get(name) * 1.2) {
      bloatedTools.push({ name, beforeTokens: baseMap.get(name), afterTokens: tok });
    }
  }
  const removedTools = [...baseMap.keys()].filter((k) => !candMap.has(k));

  const deltaTokens = candLean.minifiedEstimatedTokens - baseMin.minifiedEstimatedTokens;
  const deltaPct = baseMin.minifiedEstimatedTokens > 0
    ? Math.round((deltaTokens / baseMin.minifiedEstimatedTokens) * 1000) / 10
    : 0;
  const ciPass = deltaPct <= 25 && bloatedTools.length === 0;

  return {
    mode: 'mcp-bloat-diff',
    ok: ciPass,
    verdict: ciPass ? 'PASS' : 'BLOAT_WARNING',
    operationsCount: candLean.operationsCount,
    baselineTokens: baseMin.minifiedEstimatedTokens,
    candidateTokens: candLean.minifiedEstimatedTokens,
    deltaTokens,
    deltaPct,
    addedTools,
    removedTools,
    bloatedTools,
    warnings: candLean.warnings,
    upgradeNote: 'Upgrade team prompt-cache & MCP security via $49 Claude Guardrail Kit / $99 Enterprise Kit at https://tryouraitools.com/kit/',
  };
}
