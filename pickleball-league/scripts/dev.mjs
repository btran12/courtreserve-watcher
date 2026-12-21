#!/usr/bin/env node
// Local DinkLeague dev server: serves ./web and /api/* using the same API code and a JSON file store.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../lambda/app.mjs';
import { FileStore } from './file-store.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB_DIR = resolve(ROOT, 'web');
const PORT = Number(process.env.PORT) || 8790;
const HOST = process.env.HOST || '127.0.0.1';
const PIN_FILE = join(ROOT, '.deploy', 'admin-pin');

function resolveAdminPin() {
  const fromEnv = String(process.env.ADMIN_PIN || '').trim();
  if (fromEnv) return { pin: fromEnv, source: 'ADMIN_PIN env var' };
  try {
    const saved = readFileSync(PIN_FILE, 'utf8').trim();
    if (saved) return { pin: saved, source: '.deploy/admin-pin' };
  } catch { /* no saved PIN yet */ }
  return { pin: String(randomInt(100000, 1000000)), source: 'generated for this run' };
}

const { pin: ADMIN_PIN, source: ADMIN_PIN_SOURCE } = resolveAdminPin();
const DATA_FILE = process.env.LEAGUE_DATA || join(ROOT, '.data', 'league.json');
const MAX_BODY = 600 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const store = new FileStore(DATA_FILE);
const app = createApp({ store, adminPin: ADMIN_PIN });

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); res.end('Bad request'); return; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = resolve(WEB_DIR, `.${normalize(rel)}`);
  if (target !== WEB_DIR && !target.startsWith(WEB_DIR + sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try {
    const info = await stat(target);
    if (info.isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
    const data = await readFile(target);
    const ext = extname(target).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (err) {
    if (err.code === 'ENOENT') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found'); }
    else { res.writeHead(500); res.end('Server error'); }
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      let body;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) body = await readBody(req);
      const query = Object.fromEntries(url.searchParams.entries());
      const out = await app.handle({ method: req.method, rawPath: url.pathname, query, headers: req.headers, body });
      res.writeHead(out.statusCode, {
        ...(out.headers || {}),
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, x-admin-pin',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      });
      res.end(req.method === 'HEAD' ? undefined : out.body);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[dev] request failed:', err);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: status === 413 ? 'payload_too_large' : 'server_error', message: err.message || 'Server error' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  DinkLeague is running');
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  Organizer PIN: ${ADMIN_PIN} (${ADMIN_PIN_SOURCE})`);
  console.log(`  Data file: ${DATA_FILE}`);
  console.log('');
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
