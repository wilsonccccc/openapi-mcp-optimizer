import net from 'node:net';
import yaml from 'js-yaml';

const MAX_SPEC_BYTES = 2 * 1024 * 1024;
const BLOCKED_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'metadata.google.internal']);

function isPrivateIp(host) {
  if (BLOCKED_HOSTS.has(host.toLowerCase())) return true;
  if (net.isIPv4(host)) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (net.isIPv6(host)) {
    const low = host.toLowerCase();
    if (low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80')) return true;
  }
  return false;
}

export async function fetchOpenApiTextSafe(urlStr, { fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || '').trim());
  } catch {
    throw new Error('Invalid openApiUrl syntax.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('SSRF guard: openApiUrl must use https:// protocol.');
  }
  if (isPrivateIp(parsed.hostname)) {
    throw new Error('SSRF guard: private or loopback hosts are forbidden.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(parsed.href, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json, application/yaml, text/yaml, text/plain' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching OpenAPI URL.`);
    }
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_SPEC_BYTES) {
      throw new Error('OpenAPI payload exceeds 2 MB limit.');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export function parseOpenApiSpecText(rawText) {
  const clean = String(rawText || '').trim();
  if (!clean) {
    throw new Error('Empty OpenAPI specification.');
  }
  let doc;
  if (clean.startsWith('{')) {
    doc = JSON.parse(clean);
  } else {
    doc = yaml.load(clean, { schema: yaml.JSON_SCHEMA });
  }
  if (!doc || typeof doc !== 'object' || (!doc.openapi && !doc.swagger && !doc.paths)) {
    throw new Error('Document does not look like a valid OpenAPI 3.x / Swagger spec (missing openapi/paths).');
  }
  return doc;
}

export function resolveJsonPointer(rootDoc, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('#/')) return null;
  const parts = pointer
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = rootDoc;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return null;
    cur = cur[part];
  }
  return cur;
}

export function derefNode(rootDoc, node, seen = new Set()) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => derefNode(rootDoc, item, seen));
  }
  if (typeof node.$ref === 'string') {
    if (seen.has(node.$ref)) {
      return { type: 'object', description: `CycleRef(${node.$ref})` };
    }
    const resolved = resolveJsonPointer(rootDoc, node.$ref);
    if (!resolved) {
      return { type: 'object', description: `UnresolvedRef(${node.$ref})` };
    }
    const nextSeen = new Set(seen);
    nextSeen.add(node.$ref);
    return derefNode(rootDoc, resolved, nextSeen);
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = derefNode(rootDoc, v, seen);
  }
  return out;
}

export async function loadOpenApiDocument(payload = {}, opts = {}) {
  let rawText = typeof payload.openApiRaw === 'string' && payload.openApiRaw.trim() ? payload.openApiRaw : '';
  if (!rawText && payload.openApiUrl) {
    rawText = await fetchOpenApiTextSafe(payload.openApiUrl, opts);
  }
  if (!rawText) {
    throw new Error('Provide either openApiRaw (JSON/YAML string) or openApiUrl (public HTTPS URL).');
  }
  const doc = parseOpenApiSpecText(rawText);
  return { rawText, doc };
}
