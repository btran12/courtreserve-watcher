// AWS Lambda proxy for the CPL dashboard (Function URL event, payload v2).
//
// The upstream API only sends CORS headers for https://www.crossclubpickleball.com, so the
// GitHub Pages copy of the page cannot call it from the browser. This function forwards
// /api/cpl/* to the public API; the Function URL answers CORS for the page.
//
// The request path maps 1:1:
//   /api/cpl/v0/api/...          -> /v0/api/...
//   /api/cpl/gender/v0/api/...   -> /gender/v0/api/...
//   /api/cpl/local/v0/api/...    -> /local/v0/api/...
//
// tools/cpl/build-template.mjs inlines this file into aws/cpl-template.yaml.
const UPSTREAM = (process.env.CPL_API_BASE || 'https://cplsecureapiproxy.azurewebsites.net/api/CPLSecureApiProxy').replace(/\/+$/, '');
const TTL_MS = Number(process.env.CPL_CACHE_MS) || 5 * 60 * 1000;
const TIMEOUT_MS = Number(process.env.CPL_TIMEOUT_MS) || 25 * 1000;

const cache = new Map();

const json = (statusCode, body) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  },
  body: JSON.stringify(body),
});

async function upstream(pathAndQuery) {
  const now = Date.now();
  const hit = cache.get(pathAndQuery);
  if (hit && hit.expires > now) return { ...hit, cached: true };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(UPSTREAM + pathAndQuery, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    const body = await response.text();
    const entry = {
      status: response.status,
      body,
      type: response.headers.get('content-type') || 'application/json; charset=utf-8',
      expires: now + TTL_MS,
      cached: false,
    };
    // Cache successful reads only, so an upstream hiccup is retried on the next request.
    if (response.ok) cache.set(pathAndQuery, entry);
    return entry;
  } finally {
    clearTimeout(timer);
  }
}

const SUPPORTED = /^\/(v0|gender\/v0|local\/v0)\/api\//;

export const handler = async (event = {}) => {
  const method = event.requestContext?.http?.method || event.httpMethod || 'GET';
  if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method-not-allowed' });

  const rawPath = event.rawPath || event.path || '/';
  const pathname = rawPath.replace(/\/+$/, '') || '/';

  if (pathname === '/api/cpl/clear') {
    cache.clear();
    return json(200, { ok: true, cleared: true });
  }
  if (!pathname.startsWith('/api/cpl/')) return json(404, { error: 'not-found' });

  const query = event.rawQueryString || '';
  const upstreamPath = pathname.slice('/api/cpl'.length) + (query ? `?${query}` : '');
  if (!SUPPORTED.test(upstreamPath)) return json(400, { error: 'unsupported-path' });

  try {
    const out = await upstream(upstreamPath);
    console.log(`${out.cached ? 'cache' : 'fetch'} ${out.status} ${upstreamPath}`);
    return {
      statusCode: out.status,
      headers: {
        'content-type': out.type,
        'cache-control': 'no-store',
        'x-cpl-cache': out.cached ? 'hit' : 'miss',
      },
      body: method === 'HEAD' ? '' : out.body,
    };
  } catch (error) {
    const aborted = error && error.name === 'AbortError';
    console.error(`${aborted ? 'timeout' : 'error'} ${upstreamPath}: ${error && error.message}`);
    return json(aborted ? 504 : 502, {
      error: aborted ? 'upstream-timeout' : 'upstream-error',
      message: aborted ? 'The CPL API took too long to answer.' : String((error && error.message) || error),
    });
  }
};
