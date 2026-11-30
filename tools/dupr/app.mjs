// Shared DUPR search core — used by the local dev server (server.mjs), the Lambda handler
// (lambda.mjs) and the CloudFormation build (build-template.mjs, which inlines it).
//
// Keep this file free of imports so it can be concatenated into a single CommonJS Lambda source.

const BASE = 'https://api.dupr.com';
const API = `${BASE}/player/v1.0/search`;
const API_BY_DUPR = `${BASE}/player/search/byDuprId`;
const API_PLAYER = (id) => `${BASE}/player/v1.0/${encodeURIComponent(id)}`;
// Match history for any player, as used by the dashboard's own profile page. The old
// /match/v1.0/history/unauthenticated route is retired, and the /admin/... replacement needs
// admin access, so this is the route that works with a normal DUPR session.
const API_MATCHES = (id) => `${BASE}/player/v1.0/${encodeURIComponent(id)}/history`;
const REFRESH_URL = `${BASE}/auth/v2.0/refresh`;
const matchBody = (offset, limit) => JSON.stringify({
  filters: { eventFormat: null },
  limit,
  offset,
  sort: { order: 'DESC', parameter: 'MATCH_DATE' },
});
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_SIZE = 10; // DUPR rejects larger limits
const MATCH_PAGE = 10; // the player-history endpoint pages 10 at a time

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Accepts "name=value; name2=value2" with an optional leading "Cookie:"; a bare JWT becomes
// __Host-dupr_at (the access token cookie DUPR actually checks).
export function normalizeCookie(value) {
  let out = String(value || '')
    .replace(/^\s*cookie:\s*/i, '')
    .replace(/\r?\n[\s\S]*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!out) return '';
  if (!out.includes('=') && out.startsWith('eyJ')) out = `__Host-dupr_at=${out}`;
  return out;
}

const toRating = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const cookieAccessToken = (cookie) => (/(?:^|;\s*)__Host-dupr_at=([^;]+)/.exec(cookie || '') || [])[1] || '';

export function annotate(hit) {
  const address = hit.shortAddress || null;
  const state = (/([A-Z]{2}),\s*US$/i.exec(address || '') || [])[1]?.toUpperCase() || null;
  return {
    id: hit.duprId || hit.id,
    name: hit.fullName,
    image: hit.imageUrl || null,
    address,
    state,
    age: hit.age ?? null,
    gender: hit.gender ?? null,
    doubles: toRating(hit.ratings?.doubles),
    doublesReliability: hit.ratings?.doublesReliabilityScore ?? null,
    doublesProvisional: !!hit.ratings?.doublesProvisional,
    singles: toRating(hit.ratings?.singles),
    singlesReliability: hit.ratings?.singlesReliabilityScore ?? null,
    singlesProvisional: !!hit.ratings?.singlesProvisional,
    inRegion: !!state,
  };
}

const playerNameOf = (p) => p?.fullName || p?.fullname || '';

// Merge Set-Cookie response headers into a "name=value; name=value" cookie string. An empty
// value is how a server clears a cookie, so it removes the pair instead of storing "name=".
export function mergeSetCookies(cookie, setCookies = []) {
  const jar = new Map();
  const put = (pair) => {
    const text = String(pair || '').trim();
    const i = text.indexOf('=');
    if (i <= 0) return;
    const name = text.slice(0, i).trim();
    const value = text.slice(i + 1).trim();
    if (value) jar.set(name, value);
    else jar.delete(name);
  };
  String(cookie || '').split(';').forEach(put);
  for (const header of setCookies) put(String(header).split(';')[0]);
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

// Turn one raw DUPR match into something the page can render without knowing DUPR's schema.
export function annotateMatch(match, userId, playerName = '') {
  const teams = Array.isArray(match.teams) ? match.teams : [];
  const idMatch = (p) => p && userId != null && String(p.id) === String(userId);
  const nameMatch = (p) => p && playerName
    && playerNameOf(p).trim().toLowerCase() === String(playerName).trim().toLowerCase();
  const isMe = (p) => idMatch(p) || nameMatch(p);

  const playerTeam = teams.find((t) => isMe(t.player1) || isMe(t.player2)) || teams[0] || null;
  const opponentTeam = teams.find((t) => t !== playerTeam) || null;
  const meIsPlayer1 = !!(playerTeam && isMe(playerTeam.player1));
  const singles = match.eventFormat === 'SINGLES';
  const pre = playerTeam?.preMatchRatingAndImpact || {};
  const beforeRaw = meIsPlayer1
    ? (singles ? pre.preMatchSingleRatingPlayer1 : pre.preMatchDoubleRatingPlayer1)
    : (singles ? pre.preMatchSingleRatingPlayer2 : pre.preMatchDoubleRatingPlayer2);
  const impactRaw = meIsPlayer1
    ? (singles ? pre.matchSingleRatingImpactPlayer1 : pre.matchDoubleRatingImpactPlayer1)
    : (singles ? pre.matchSingleRatingImpactPlayer2 : pre.matchDoubleRatingImpactPlayer2);

  const games = [];
  for (let i = 1; i <= 5; i += 1) {
    const you = playerTeam?.[`game${i}`];
    const them = opponentTeam?.[`game${i}`];
    if (you == null || you === -1) break;
    games.push([you, them]);
  }

  const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  // Each team carries its own preMatchRatingAndImpact, so every player's rating for this
  // match is already in the payload. Fall back to the player object's current rating.
  const ratingOf = (team, which) => {
    const t = team?.preMatchRatingAndImpact || {};
    return num(which === 1
      ? (singles ? t.preMatchSingleRatingPlayer1 : t.preMatchDoubleRatingPlayer1)
      : (singles ? t.preMatchSingleRatingPlayer2 : t.preMatchDoubleRatingPlayer2));
  };
  const playerEntry = (p, team, which) => {
    if (!p) return null;
    const preRating = ratingOf(team, which);
    const current = p.ratings || {};
    return {
      name: playerNameOf(p),
      image: p.imageUrl || null,
      rating: preRating ?? num(singles ? current.singles : current.doubles),
    };
  };

  const partner = playerTeam ? (meIsPlayer1 ? playerTeam.player2 : playerTeam.player1) : null;
  const partnerEntry = partner ? playerEntry(partner, playerTeam, meIsPlayer1 ? 2 : 1) : null;
  const opponents = [1, 2]
    .map((which) => playerEntry(which === 1 ? opponentTeam?.player1 : opponentTeam?.player2, opponentTeam, which))
    .filter(Boolean);

  return {
    id: match.matchId ?? match.id,
    date: match.eventDate || match.matchDate || null,
    event: match.eventName || match.event || null,
    format: match.eventFormat || null,
    matchPlayType: match.matchPlayType || null,
    won: playerTeam ? !!playerTeam.winner : null,
    partner: partnerEntry,
    opponents,
    games,
    before: num(beforeRaw),
    impact: num(impactRaw),
  };
}

export function createEngine(env = process.env, options = {}) {
  const cookie = normalizeCookie(env.DUPR_COOKIE || '');
  const accessToken = (/(?:^|;\s*)__Host-dupr_at=([^;]+)/.exec(cookie) || [])[1] || '';
  const persistCookie = typeof options.persistCookie === 'function' ? options.persistCookie : null;
  const reloadCookie = typeof options.reloadCookie === 'function' ? options.reloadCookie : null;
  const cfg = {
    cookie,
    accessToken,
    states: (env.DUPR_STATES || 'CT,MA').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    lat: Number(env.DUPR_LAT) || 41.5623209,
    lng: Number(env.DUPR_LNG) || -72.6506488,
    maxPages: Math.max(1, Number(env.DUPR_MAX_PAGES) || 3),
    throttleMs: Number(env.DUPR_THROTTLE_MS) || 250,
    ttlMs: (Number(env.DUPR_CACHE_MINUTES) || 360) * 60_000,
    explicitAuth: env.DUPR_AUTH || '',
  };

  const cache = new Map();
  const idCache = new Map();
  const playerCache = new Map();
  const matchCache = new Map();
  let authMode = cfg.explicitAuth ? 'header' : 'cookie'; // flips to 'header' if DUPR prefers that

  // Auth context for one request: the user's own cookie when supplied, else the configured default.
  const authFrom = (cookieHeader) => {
    const supplied = normalizeCookie(cookieHeader || '');
    if (!supplied) return { cookie: cfg.cookie, accessToken: cfg.accessToken, explicitAuth: cfg.explicitAuth, supplied: false };
    return { cookie: supplied, accessToken: cookieAccessToken(supplied), explicitAuth: cfg.explicitAuth, supplied: true };
  };
  const defaultAuth = () => authFrom('');

  const baseHeaders = {
    accept: 'application/json',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
    pragma: 'no-cache',
    expires: '0',
    origin: 'https://dashboard.dupr.com',
    referer: 'https://dashboard.dupr.com/',
    'user-agent': UA,
    'x-dupr-client-capabilities': 'totp,webauthn',
  };

  // The configured session carries __Host-dupr_rt, so it can mint a new access token when
  // DUPR answers 401/403. Refreshes are single-flight and briefly backed off after a failure.
  const hasRefreshToken = () => /(?:^|;\s*)__Host-dupr_rt=/.test(cfg.cookie || '');
  let refreshing = null;
  let refreshFailedAt = 0;

  async function refreshCookie() {
    if (!hasRefreshToken()) return null;
    if (refreshing) return refreshing;
    if (Date.now() - refreshFailedAt < 60_000) return null;

    refreshing = (async () => {
      try {
        const res = await fetch(REFRESH_URL, {
          method: 'POST',
          headers: { ...baseHeaders, cookie: cfg.cookie },
        });
        let json = null;
        try { json = await res.json(); } catch { /* an empty body is normal */ }
        if (res.status !== 200) {
          // Another warm container may have rotated the refresh token first; pick up its
          // cookie and let the caller retry with that instead of failing the request.
          if (reloadCookie) {
            const latest = await reloadCookie();
            if (latest && latest !== cfg.cookie) {
              cfg.cookie = latest;
              cfg.accessToken = cookieAccessToken(latest);
              refreshFailedAt = 0;
              return latest;
            }
          }
          refreshFailedAt = Date.now();
          return null;
        }

        const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        let next = mergeSetCookies(cfg.cookie, setCookies);
        // Defensive: some deployments answer with the tokens in the body instead.
        if (json?.accessToken) next = mergeSetCookies(next, [`__Host-dupr_at=${json.accessToken}`]);
        if (json?.refreshToken) next = mergeSetCookies(next, [`__Host-dupr_rt=${json.refreshToken}`]);
        if (!next || next === cfg.cookie) return null;

        cfg.cookie = next;
        cfg.accessToken = cookieAccessToken(next);
        refreshFailedAt = 0;
        if (persistCookie) {
          try { await persistCookie(next); } catch (e) { console.error('persist cookie failed:', e.message); }
        }
        return next;
      } catch {
        refreshFailedAt = Date.now();
        return null;
      } finally {
        refreshing = null;
      }
    })();

    return refreshing;
  }

  async function callApi(url, { method = 'GET', body, headers: extraHeaders = {} } = {}, auth, mode = authMode) {
    const useHeader = mode === 'header';
    const authHeaders = useHeader
      ? { authorization: auth.explicitAuth || (auth.accessToken ? `Bearer ${auth.accessToken}` : '') }
      : (auth.cookie ? { cookie: auth.cookie } : {});
    const res = await fetch(url, {
      method,
      headers: {
        ...baseHeaders,
        ...(body ? { 'content-type': 'application/json; charset=UTF-8' } : {}),
        ...extraHeaders,
        ...authHeaders,
      },
      body,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON, e.g. a block page */ }
    return { status: res.status, json, text, mode };
  }

  // Cookie first; if DUPR rejects it, try a refresh (configured session only), then the
  // access token as a bearer header.
  async function callWithAuth(url, opts, auth) {
    // A refresh replaces cfg.cookie, so a snapshot taken earlier in the same request can be
    // stale; re-read the configured session unless the caller supplied their own cookie.
    const current = auth.supplied ? auth : defaultAuth();
    const first = await callApi(url, opts, current);
    if (first.status !== 401 && first.status !== 403) return first;

    if (!current.supplied && hasRefreshToken()) {
      const fresh = await refreshCookie();
      if (fresh) {
        const retry = await callApi(url, opts, defaultAuth());
        if (retry.status !== 401 && retry.status !== 403) return retry;
      }
    }

    if (authMode !== 'cookie' || (!current.accessToken && !current.explicitAuth)) return first;
    const second = await callApi(url, opts, current, 'header');
    if (second.status === 200) { authMode = 'header'; return second; }
    return first;
  }

  const searchBody = (query, offset) => JSON.stringify({
    limit: PAGE_SIZE,
    offset,
    query,
    exclude: [],
    includeUnclaimedPlayers: true,
    filter: { lat: cfg.lat, lng: cfg.lng, rating: { maxRating: null, minRating: null }, locationText: '' },
  });

  const searchPage = (query, offset, auth, mode = authMode) =>
    callApi(API, { method: 'POST', body: searchBody(query, offset) }, auth, mode);

  const searchWithAuth = (query, offset, auth) =>
    callWithAuth(API, { method: 'POST', body: searchBody(query, offset) }, auth);

  const failureMessage = (json) => {
    if (!json) return null;
    const errors = Array.isArray(json.errors)
      ? json.errors.map((e) => e?.message).filter(Boolean).join('; ')
      : '';
    return json.message || errors || json.error || null;
  };

  // One hint per reason the configured session can be rejected: nothing stored, a stored
  // cookie without a refresh token, and a refresh that DUPR refused (session really over).
  const rejectedHint = (auth) => {
    if (auth.supplied) {
      return 'The cookie you supplied was rejected — it is probably expired; copy a fresh __Host-dupr_at from dashboard.dupr.com.';
    }
    if (!cfg.cookie && !cfg.explicitAuth) {
      return 'Copy the __Host-dupr_at cookie (api.dupr.com) into the DUPR_COOKIE setting.';
    }
    if (hasRefreshToken()) {
      return 'The stored session was rejected and could not be renewed — log in at dashboard.dupr.com and store a fresh cookie.';
    }
    return 'The __Host-dupr_at access token was rejected — it has probably expired; copy a fresh cookie, including __Host-dupr_rt so it can renew itself.';
  };

  const failure = (res, auth) => {
    const rejected = res.status === 401 || res.status === 403;
    return {
      status: res.status,
      error: rejected ? 'cookie-rejected' : 'request-failed',
      message: failureMessage(res.json) || `HTTP ${res.status}`,
      hint: rejected ? rejectedHint(auth) : undefined,
    };
  };

  // DUPR's match-history/profile endpoints take the internal numeric user id, while search results
  // expose the 6-character DUPR id. Map one to the other once per warm container.
  async function resolveUserId(duprId, auth) {
    const key = String(duprId);
    const cached = idCache.get(key);
    if (cached && Date.now() - cached.at < cfg.ttlMs) return cached.value;

    const res = await callWithAuth(API_BY_DUPR, {
      method: 'POST',
      body: JSON.stringify({ duprId: key }),
    }, auth);
    if (res.status !== 200 || !res.json) return { ...failure(res, auth), duprId: key, userId: null };

    const list = res.json.results
      || (Array.isArray(res.json.result) ? res.json.result : res.json.result?.results)
      || res.json.result?.hits
      || [];
    const first = Array.isArray(list) ? list[0] : null;
    const value = { duprId: key, userId: first?.userId ?? first?.id ?? null, profile: first || null };
    idCache.set(key, { at: Date.now(), value });
    return value;
  }

  async function profile(duprId, auth = defaultAuth()) {
    const key = String(duprId);
    const cached = playerCache.get(key);
    if (cached && Date.now() - cached.at < cfg.ttlMs) return { ...cached.value, cached: true };

    const resolved = await resolveUserId(key, auth);
    if (resolved.error) return resolved;

    const userId = resolved.userId || key;
    const res = await callWithAuth(API_PLAYER(userId), { method: 'GET' }, auth);
    if (res.status !== 200 || !res.json) {
      return { duprId: key, userId, ...failure(res, auth), player: null };
    }
    const player = res.json.result?.user || res.json.result || res.json.user || res.json;
    const value = { duprId: key, userId, status: res.status, player, resolved: resolved.profile || null };
    playerCache.set(key, { at: Date.now(), value });
    return value;
  }

  async function matches(duprId, { offset = 0, limit = MATCH_PAGE, playerName = '' } = {}, auth = defaultAuth()) {
    const key = String(duprId);
    const off = Math.max(0, Number(offset) || 0);
    const lim = Math.min(10, Math.max(1, Number(limit) || MATCH_PAGE));
    const cacheKey = `${key}:${off}:${lim}:${String(playerName).toLowerCase()}`;
    const cached = matchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < cfg.ttlMs) return { ...cached.value, cached: true };

    const resolved = await resolveUserId(key, auth);
    if (resolved.error) {
      return { duprId: key, offset: off, limit: lim, hits: [], total: 0, hasMore: false, ...resolved };
    }

    const userId = resolved.userId || key;
    const res = await callWithAuth(API_MATCHES(userId), { method: 'POST', body: matchBody(off, lim) }, auth);
    if (res.status !== 200 || !res.json || res.json.status === 'FAILURE') {
      return { duprId: key, userId, offset: off, limit: lim, hits: [], total: 0, hasMore: false, ...failure(res, auth) };
    }

    // The player-history route answers with { result: { hits, hasMore } }; keep the admin/legacy
    // { results: [{ hits }] } shape working too.
    const result = res.json.result
      || (Array.isArray(res.json.results) ? res.json.results[0] : null)
      || res.json;
    const rawHits = Array.isArray(result?.hits) ? result.hits : (Array.isArray(result) ? result : []);
    const total = result?.total ?? null;
    const hits = rawHits.map((match) => annotateMatch(match, userId, playerName));
    const value = {
      duprId: key,
      userId,
      offset: off,
      limit: lim,
      total,
      hits,
      hasMore: result?.hasMore ?? (total != null ? off + hits.length < total : hits.length >= lim),
    };
    matchCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }

  async function lookup(query, auth = defaultAuth()) {
    const key = String(query).toLowerCase().replace(/\s+/g, ' ').trim();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < cfg.ttlMs) return { ...hit, cached: true };

    const hits = [];
    let total = 0;
    let status = 0;
    for (let page = 0; page < cfg.maxPages; page += 1) {
      const res = await searchWithAuth(query, page * PAGE_SIZE, auth);
      status = res.status;
      if (res.status === 401 || res.status === 403) {
        return { query, hits: [], total: 0, ...failure(res, auth) };
      }
      if (res.status !== 200 || !res.json) {
        return { query, status, error: 'request-failed', message: res.json?.message || `HTTP ${res.status}`, hits: [], total: 0 };
      }
      total = res.json.result?.total ?? 0;
      const pageHits = res.json.result?.hits || [];
      hits.push(...pageHits);
      if (hits.length >= total || !pageHits.length) break;
      await sleep(cfg.throttleMs);
    }

    const entry = { at: Date.now(), query, status, total, hits: hits.map(annotate), error: null };
    cache.set(key, entry);
    return entry;
  }

  return {
    cfg,
    cache,
    authFrom,
    lookup,
    profile,
    matches,
    refresh: refreshCookie,
    get authMode() { return authMode; },
    async verify(auth = defaultAuth()) {
      if (!auth.cookie && !auth.explicitAuth) return { ok: false, reason: 'no-cookie', userCookie: auth.supplied };
      const probe = await searchWithAuth('pickleball', 0, auth);
      if (probe.status === 200) return { ok: true, authMode: probe.mode, userCookie: auth.supplied };
      return {
        ok: false,
        reason: probe.status === 401 || probe.status === 403 ? 'cookie-rejected' : `http-${probe.status}`,
        message: probe.json?.message,
        userCookie: auth.supplied,
      };
    },
    async bulk(names, auth = defaultAuth()) {
      const results = [];
      for (const name of names) {
        try {
          results.push(await lookup(name, auth));
        } catch (e) {
          results.push({ query: name, error: 'request-failed', message: e.message, hits: [], total: 0 });
        }
        if (results.at(-1).error === 'cookie-rejected') break; // no point hammering DUPR
        await sleep(cfg.throttleMs);
      }
      return results;
    },
    status() {
      return {
        cookieSet: !!cfg.cookie,
        accessTokenFound: !!cfg.accessToken,
        refreshTokenFound: hasRefreshToken(),
        authMode,
        states: cfg.states,
        lat: cfg.lat,
        lng: cfg.lng,
        cached: cache.size,
        maxPages: cfg.maxPages,
      };
    },
    // optional on-disk cache for the local server; Lambda simply skips it
    loadCache(file, fs) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const [k, v] of Object.entries(raw)) cache.set(k, v);
      } catch { /* first run */ }
    },
    saveCache(file, fs) {
      try {
        fs.writeFileSync(file, JSON.stringify(Object.fromEntries(cache), null, 1));
      } catch { /* read-only fs, ignore */ }
    },
  };
}

// One router shared by the HTTP server and the Lambda adapter.
export function createRouter(engine, { html = '', token = '', origin = '*' } = {}) {
  const cors = {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-headers': 'content-type,x-dupr-token,x-dupr-cookie',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  };
  const json = (statusCode, body, extra = {}) => ({
    statusCode,
    headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
    body: JSON.stringify(body),
  });

  return async function route(method, pathname, params = {}, bodyText = '', headers = {}) {
    if (method === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      if (!html) return json(404, { error: 'page-not-bundled' });
      return { statusCode: 200, headers: { ...cors, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: html };
    }

    if (pathname.startsWith('/api/') && token) {
      const sent = headers['x-dupr-token'] || headers['X-Dupr-Token'] || '';
      if (sent !== token) {
        return json(401, { error: 'bad-token', message: 'Missing or wrong x-dupr-token header' });
      }
    }

    // A caller may send their own DUPR cookie for this request; otherwise the configured default is used.
    const auth = engine.authFrom(headers['x-dupr-cookie'] || headers['X-Dupr-Cookie'] || '');

    if (method === 'GET' && pathname === '/api/status') return json(200, { ...engine.status(), userCookie: auth.supplied });
    if (method === 'GET' && pathname === '/api/verify') return json(200, await engine.verify(auth));

    const matchHistoryRoute = /^\/api\/player\/([^/]+)\/matches$/.exec(pathname);
    if (method === 'GET' && matchHistoryRoute) {
      const duprId = decodeURIComponent(matchHistoryRoute[1]);
      const offset = Math.max(0, Number(params.offset) || 0);
      const limit = Math.min(50, Math.max(1, Number(params.limit) || 20));
      const playerName = String(params.name || '').slice(0, 100);
      try {
        const payload = await engine.matches(duprId, { offset, limit, playerName }, auth);
        const status = payload.error === 'cookie-rejected' ? 401 : payload.error ? 502 : 200;
        return json(status, { ...payload, userCookie: auth.supplied });
      } catch (e) {
        return json(502, { error: 'request-failed', message: e.message });
      }
    }

    const playerRoute = /^\/api\/player\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && playerRoute) {
      const duprId = decodeURIComponent(playerRoute[1]);
      try {
        const payload = await engine.profile(duprId, auth);
        const status = payload.error === 'cookie-rejected' ? 401 : payload.error ? 502 : 200;
        return json(status, { ...payload, userCookie: auth.supplied });
      } catch (e) {
        return json(502, { error: 'request-failed', message: e.message });
      }
    }

    if (method === 'GET' && pathname === '/api/search') {
      const q = String(params.q || '').trim();
      if (!q) return json(400, { error: 'missing q' });
      try {
        return json(200, { ...(await engine.lookup(q, auth)), userCookie: auth.supplied });
      } catch (e) {
        return json(502, { error: 'request-failed', message: e.message });
      }
    }

    if (method === 'POST' && pathname === '/api/bulk') {
      let body;
      try {
        body = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        return json(400, { error: 'bad json' });
      }
      const names = (body.names || []).map((n) => String(n).trim()).filter(Boolean).slice(0, 200);
      if (!names.length) return json(400, { error: 'missing names' });
      try {
        return json(200, { results: await engine.bulk(names, auth), userCookie: auth.supplied });
      } catch (e) {
        return json(502, { error: 'request-failed', message: e.message });
      }
    }

    return json(404, { error: 'not found' });
  };
}
