// Local dev server: `npm run cpl` → http://localhost:8788
//
// The CPL API only allows CORS from https://www.crossclubpickleball.com, so the page cannot
// call it directly from localhost. This wrapper serves the page and forwards /api/cpl/* to the
// public upstream, with a short in-memory cache so tab switches do not re-hit the API.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8788;
const UPSTREAM = (process.env.CPL_API_BASE || 'https://cplsecureapiproxy.azurewebsites.net/api/CPLSecureApiProxy').replace(/\/+$/, '');
const TTL_MS = Number(process.env.CPL_CACHE_MS) || 5 * 60 * 1000;
const TIMEOUT_MS = Number(process.env.CPL_TIMEOUT_MS) || 25 * 1000;

const cache = new Map();

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(text);
}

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
    // Only cache successful reads; a temporary upstream error should retry next time.
    if (response.ok) cache.set(pathAndQuery, entry);
    return entry;
  } finally {
    clearTimeout(timer);
  }
}

const html = await fs.readFile(path.join(HERE, 'index.html'));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method-not-allowed' });
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : html);
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/cpl/clear') {
    cache.clear();
    sendJson(res, 200, { ok: true, cleared: true });
    return;
  }

  if (pathname.startsWith('/api/cpl/')) {
    const upstreamPath = pathname.slice('/api/cpl'.length) + url.search;
    if (!upstreamPath.startsWith('/v0/api/') && !upstreamPath.startsWith('/local/v0/api/') && !upstreamPath.startsWith('/gender/v0/api/')) {
      sendJson(res, 400, { error: 'unsupported-path' });
      return;
    }
    try {
      const out = await upstream(upstreamPath);
      res.writeHead(out.status, {
        'content-type': out.type,
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
        'x-cpl-cache': out.cached ? 'hit' : 'miss',
      });
      res.end(req.method === 'HEAD' ? undefined : out.body);
      console.log(`${out.cached ? 'cache' : 'fetch'} ${out.status} ${upstreamPath}`);
    } catch (error) {
      const aborted = error && error.name === 'AbortError';
      sendJson(res, aborted ? 504 : 502, {
        error: aborted ? 'upstream-timeout' : 'upstream-error',
        message: aborted ? 'The CPL API took too long to answer.' : String(error && error.message || error),
      });
    }
    return;
  }

  sendJson(res, 404, { error: 'not-found' });
});

server.listen(PORT, () => {
  console.log(`CPL league dashboard → http://localhost:${PORT}`);
  console.log(`  upstream: ${UPSTREAM}`);
  console.log(`  cache: ${TTL_MS / 1000}s · region filter: CT / MA`);
});
