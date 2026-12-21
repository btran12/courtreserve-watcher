/* DinkLeague front-end — vanilla JS SPA, no build step. */
(() => {
  'use strict';

  function resolveApiBase() {
    const cfg = window.LEAGUE_CONFIG || {};
    const apiBase = String(cfg.apiBase || '/api').replace(/\/+$/, '');
    const remote = String(cfg.remoteApiBase || '').replace(/\/+$/, '');
    const localHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname);
    // Static hosts (GitHub Pages) have no same-origin API — call the deployed service instead.
    if (remote && apiBase.startsWith('/') && !localHost) return remote;
    return apiBase;
  }
  const API_BASE = resolveApiBase();
  const TEAM_COLORS = ['#0E7A6B', '#2563EB', '#E4572E', '#8B5CF6', '#D97706', '#DB2777', '#0891B2', '#4D7C0F', '#475569', '#B91C1C'];
  const GENDER_LABELS = { '': '', M: 'Man', F: 'Woman', X: 'Other' };
  const STEP_LABELS = ['League basics', 'Format & scoring', 'Rosters & schedule', 'Review'];
  const PAGE_NAMES = ['home', 'schedule', 'courtside', 'score', 'standings', 'teams', 'players', 'setup', 'leagues', 'new-league'];

  // ── Tiny helpers ───────────────────────────────────────────────────────────

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const pad2 = (n) => String(n).padStart(2, '0');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
  const uniqueBy = (arr, key) => { const seen = new Set(); return arr.filter((x) => { const k = x[key]; if (seen.has(k)) return false; seen.add(k); return true; }); };
  const sum = (arr, fn = (x) => x) => arr.reduce((a, b) => a + fn(b), 0);

  function ssGet(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
  function ssSet(key, value) { try { if (value == null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* private mode */ } }
  function lsGet(key) { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; } }
  function lsSet(key, value) { try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } }

  function parseDate(dateStr) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(y, m - 1, d, 12, 0, 0, 0);
  }
  function isoDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function todayISO() { return isoDate(new Date()); }
  function isValidISODate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  function addDaysISO(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }
  function nextMondayISO() {
    const d = new Date(); d.setHours(12, 0, 0, 0);
    const add = ((8 - d.getDay()) % 7) || 7;
    d.setDate(d.getDate() + add);
    return isoDate(d);
  }
  function fmtDate(dateStr, { weekday = false, year = false } = {}) {
    if (!dateStr) return '';
    const opts = { month: 'short', day: 'numeric' };
    if (weekday) opts.weekday = 'short';
    if (year) opts.year = 'numeric';
    return parseDate(dateStr).toLocaleDateString('en-US', opts);
  }
  function fmtDateLong(dateStr) {
    if (!dateStr) return '';
    return parseDate(dateStr).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }
  function fmtTime(t) {
    const [h, m] = String(t || '00:00').split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM';
    return `${((h + 11) % 12) + 1}:${pad2(m)} ${ap}`;
  }
  function relTime(ts) {
    const diff = Date.now() - Number(ts || 0);
    if (!Number.isFinite(diff) || diff < 0) return 'just now';
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}d ago`;
    return fmtDate(new Date(ts).toISOString().slice(0, 10), { year: true });
  }
  function pct(n) { return `${Math.round((Number(n) || 0) * 100)}%`; }
  function signed(n) { const v = Number(n) || 0; return v > 0 ? `+${v}` : String(v); }
  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  // ── Icons & brand ──────────────────────────────────────────────────────────

  const ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 6H4a3 3 0 0 0 3 3M17 6h3a3 3 0 0 1-3 3"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M16 11h6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    check: '<path d="m20 6-11 11-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    'arrow-left': '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    'arrow-right': '<path d="M5 12h14M12 5l7 7-7 7"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    'map-pin': '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1Z"/>',
    crown: '<path d="m2 6 4 11h12l4-11-5.5 4L12 4 7.5 10Z"/><path d="M5 21h14"/>',
    cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .9-8.9A7 7 0 0 0 4.3 12 3.5 3.5 0 0 0 6 19Z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
    play: '<path d="m7 4 13 8-13 8Z"/>',
    rotate: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    sparkles: '<path d="m12 3-1.9 5.1L5 10l5.1 1.9L12 17l1.9-5.1L19 10l-5.1-1.9Z"/><path d="M5 3v4M3 5h4M19 17v4M17 19h4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.9.7a2 2 0 0 1 1.7 2Z"/>',
    login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    swap: '<path d="m17 1 4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
    zap: '<path d="M13 2 3 14h8l-1 8 10-12h-8Z"/>',
    folders: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"/>',
  };

  function icon(name, size = 18, cls = '') {
    return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.dot}</svg>`;
  }

  function brandMark(size = 36) {
    return `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="12" fill="#C8F135"/>
      <g transform="rotate(-28 20 20)">
        <rect x="13.5" y="7" width="13" height="18" rx="6.5" fill="#0F3D34"/>
        <rect x="18.3" y="24" width="3.4" height="9.5" rx="1.7" fill="#0F3D34"/>
        <g fill="#C8F135"><circle cx="17.5" cy="13.5" r="1"/><circle cx="22.5" cy="13.5" r="1"/><circle cx="17.5" cy="17.5" r="1"/><circle cx="22.5" cy="17.5" r="1"/></g>
      </g>
      <circle cx="30" cy="29.5" r="4.2" fill="#fff" stroke="#0F3D34" stroke-width="1.4"/>
      <g fill="#0F3D34"><circle cx="28.6" cy="28.4" r=".8"/><circle cx="31.3" cy="28.6" r=".8"/><circle cx="28.8" cy="31" r=".8"/><circle cx="31.4" cy="30.9" r=".8"/></g>
    </svg>`;
  }

  function logoWord(light = false) {
    return `<span class="brand-word ${light ? 'on-dark' : ''}">Dink<span>League</span></span>`;
  }

  // ── App state ──────────────────────────────────────────────────────────────

  const S = {
    data: null, admin: false, pin: ssGet('dinkleague_pin') || '',
    leagueId: lsGet('dinkleague_league') || null, leagues: [],
    booted: false, loading: true, loadError: null, refreshing: false,
    route: { name: 'home', query: new URLSearchParams() },
    wizard: null, modal: null, modalBusy: false,
    scheduleWeek: null, courtsideFilter: 'ready', courtsideWeek: 'all',
    standingsView: 'teams', standingsMinGames: 0, standingsQuery: '',
    playerFilter: { q: '', status: 'all', team: 'all' },
    scoring: null, scoreBanner: null, availBusy: false,
  };

  const IDX = { players: new Map(), teams: new Map(), weeks: new Map(), matches: new Map(), teamByPlayer: new Map() };

  function rebuildIndexes() {
    IDX.players.clear(); IDX.teams.clear(); IDX.weeks.clear(); IDX.matches.clear(); IDX.teamByPlayer.clear();
    const d = S.data; if (!d) return;
    for (const p of d.players || []) IDX.players.set(p.id, p);
    for (const t of d.teams || []) { IDX.teams.set(t.id, t); for (const id of t.roster || []) IDX.teamByPlayer.set(id, t.id); }
    for (const w of d.weeks || []) IDX.weeks.set(w.weekNumber, w);
    for (const m of d.matches || []) IDX.matches.set(m.id, m);
  }
  function setData(d) {
    S.data = d; rebuildIndexes();
    S.leagues = Array.isArray(d?.leagues) ? d.leagues : [];
    const selected = d?.meta?.selectedLeagueId || d?.league?.id || null;
    if (selected && selected !== S.leagueId) { S.leagueId = selected; lsSet('dinkleague_league', selected); }
    else if (!selected && S.leagueId && S.leagues.length) { S.leagueId = null; lsSet('dinkleague_league', null); }
  }
  const league = () => S.data?.league || null;
  const isArchived = () => league()?.status === 'archived';
  const canManage = () => S.admin && !isArchived();
  const teamById = (id) => IDX.teams.get(id) || { id, name: 'Unknown team', color: '#64748B', roster: [], active: false };
  const playerById = (id) => IDX.players.get(id) || { id, name: 'Unknown player', active: false, gender: '', dupr: null };
  const weekByNumber = (n) => IDX.weeks.get(Number(n)) || null;
  const matchesForWeek = (n) => (S.data.matches || []).filter((m) => m.weekNumber === Number(n));
  function weekCounts(n) {
    const ms = matchesForWeek(n);
    return { total: ms.length, final: ms.filter((m) => m.status === 'final').length, scheduled: ms.filter((m) => m.status !== 'final').length };
  }
  function weekState(n) {
    const c = weekCounts(n);
    if (c.total === 0) return { key: 'open', label: 'Open' };
    if (c.final === c.total) return { key: 'final', label: 'Final' };
    if (c.final > 0) return { key: 'live', label: 'In progress' };
    return { key: 'scheduled', label: 'Scheduled' };
  }
  function activeTeams() { return (S.data?.teams || []).filter((t) => t.active !== false); }
  function rosteredPlayerIds() { const s = new Set(); for (const t of S.data?.teams || []) for (const id of t.roster || []) s.add(id); return s; }

  function effectiveRosterIds(team, week) {
    const subs = (week?.subs || []).filter((s) => s.teamId === team.id);
    const out = new Set(subs.map((s) => s.outPlayerId));
    const seen = new Set(); const ids = [];
    for (const id of team.roster || []) if (!out.has(id) && !seen.has(id)) { seen.add(id); ids.push(id); }
    for (const s of subs) if (!seen.has(s.inPlayerId)) { seen.add(s.inPlayerId); ids.push(s.inPlayerId); }
    return ids;
  }
  function activeEffectiveRosterIds(team, week) {
    return effectiveRosterIds(team, week).filter((id) => IDX.players.get(id)?.active !== false);
  }
  function availableForTeam(team, week) {
    const av = week?.availability || {};
    return activeEffectiveRosterIds(team, week).filter((id) => av[id] !== false);
  }
  function subForOut(week, teamId, playerId) {
    return (week?.subs || []).find((s) => s.teamId === teamId && s.outPlayerId === playerId) || null;
  }
  function teamRecord(teamId) { return (S.data?.standings?.teams || []).find((t) => t.teamId === teamId) || null; }

  function rosterWarnings(week) {
    const l = league(); const out = [];
    for (const t of activeTeams()) {
      if ((t.roster || []).length < l.minRosterSize) out.push(`${t.name}: roster below minimum (${(t.roster || []).length}/${l.minRosterSize})`);
      else {
        const avail = availableForTeam(t, week).length;
        if (avail < l.minAvailablePerTeam) out.push(`${t.name}: ${plural(avail, 'player')} available, needs ${l.minAvailablePerTeam}`);
      }
    }
    return out;
  }

  // ── Small view helpers ─────────────────────────────────────────────────────

  function avatar(name, color = '#0F3D34', size = '') {
    return `<span class="avatar ${size}" style="--av-bg:${esc(color)}" aria-hidden="true">${esc(initials(name))}</span>`;
  }
  function teamDot(team, size = 10) {
    return `<span class="team-dot" style="--dot:${esc(team.color || '#64748B')};width:${size}px;height:${size}px" aria-hidden="true"></span>`;
  }
  function teamChip(team) {
    return `<span class="team-chip">${teamDot(team, 9)}<span>${esc(team.name)}</span></span>`;
  }
  function statusPill(status, extra = '') {
    if (status === 'final') return `<span class="pill pill-final ${extra}">${icon('check', 13)} Final</span>`;
    if (status === 'live') return `<span class="pill pill-live ${extra}">${icon('dot', 12)} In progress</span>`;
    if (status === 'scheduled') return `<span class="pill pill-scheduled ${extra}">${icon('clock', 13)} Scheduled</span>`;
    return `<span class="pill ${extra}">${icon('circle', 12)} Open</span>`;
  }
  function emptyState(iconName, title, text, actions = '') {
    return `<div class="empty-state"><div class="empty-icon">${icon(iconName, 30)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${actions ? `<div class="empty-actions">${actions}</div>` : ''}</div>`;
  }
  function pageHead({ eyebrow, title, subtitle, actions = '' }) {
    return `<header class="page-head"><div class="page-head-copy"><p class="eyebrow">${esc(eyebrow)}</p><h1>${title}</h1>${subtitle ? `<p class="page-sub">${subtitle}</p>` : ''}</div>${actions ? `<div class="page-actions">${actions}</div>` : ''}</header>`;
  }
  function adminChip() {
    if (S.admin) return `<button type="button" class="admin-chip is-admin" data-action="lock-admin" title="Lock organizer mode">${icon('unlock', 15)}<span>Organizer</span></button>`;
    return `<button type="button" class="admin-chip" data-action="open-auth" title="Organizer sign in">${icon('lock', 15)}<span>Organizer sign in</span></button>`;
  }
  function signInPrompt(message = 'Organizer access is needed for this action.') {
    return `<div class="signin-note">${icon('lock', 16)}<span>${esc(message)}</span><button type="button" class="btn btn-sm btn-outline" data-action="open-auth">Unlock</button></div>`;
  }

  // ── API ────────────────────────────────────────────────────────────────────

  class ApiError extends Error {
    constructor(message, status = 0) { super(message); this.name = 'ApiError'; this.status = status; }
  }

  function clearPinAndLock() {
    S.pin = ''; S.admin = false; ssSet('dinkleague_pin', null);
  }

  async function api(path, { method = 'GET', body, withPin = true } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (withPin && S.pin) headers['x-admin-pin'] = S.pin;
    let res;
    const url = S.leagueId ? `${API_BASE}${path}${path.includes('?') ? '&' : '?'}league=${encodeURIComponent(S.leagueId)}` : `${API_BASE}${path}`;
    try {
      res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
    } catch {
      throw new ApiError('Cannot reach the league server. Check your connection and try again.', 0);
    }
    let payload = null;
    try { payload = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) {
      if (res.status === 401 && withPin && S.pin && !path.startsWith('/auth')) {
        clearPinAndLock();
        if (S.scoring) S.scoring.readonly = true;
        setTimeout(() => { openAuthModal('Organizer mode was locked. Enter your PIN to keep editing.'); if (S.route.name !== 'score') render(); }, 0);
      }
      throw new ApiError(payload?.message || `Request failed (${res.status}).`, res.status);
    }
    return payload;
  }

  async function mutate(path, { method = 'POST', body = {} } = {}) {
    const res = await api(path, { method, body });
    if (res && res.state) { setData(res.state); S.admin = !!res.state.meta?.isAdmin; }
    return res;
  }

  async function fetchBootstrap() {
    const d = await api('/bootstrap', { withPin: true });
    setData(d);
    S.admin = !!d.meta?.isAdmin && !!S.pin;
    return d;
  }

  async function unlockWithPin(pin) {
    let res;
    try {
      res = await fetch(`${API_BASE}/auth`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-pin': pin }, body: '{}', cache: 'no-store' });
    } catch { throw new ApiError('Cannot reach the league server. Check your connection and try again.', 0); }
    let payload = null; try { payload = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new ApiError(payload?.message || 'Incorrect organizer PIN.', res.status);
    const previousPin = S.pin;
    S.pin = pin; S.admin = true;
    try {
      const d = await api('/bootstrap', { withPin: true });
      setData(d);
    } catch (err) {
      S.pin = previousPin; S.admin = false;
      throw err;
    }
    ssSet('dinkleague_pin', pin);
  }

  // ── Toasts ─────────────────────────────────────────────────────────────────

  function toast(message, type = 'success') {
    const root = $('#toasts'); if (!root) return;
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const ico = type === 'error' ? 'alert' : type === 'info' ? 'info' : 'check';
    el.innerHTML = `${icon(ico, 18)}<span>${esc(message)}</span><button type="button" class="toast-x" aria-label="Dismiss">${icon('x', 15)}</button>`;
    el.querySelector('.toast-x').addEventListener('click', () => dismissToast(el));
    root.appendChild(el);
    const timer = setTimeout(() => dismissToast(el), type === 'error' ? 5600 : 3600);
    el.addEventListener('remove', () => clearTimeout(timer), { once: true });
  }
  function dismissToast(el) {
    if (!el || !el.isConnected) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }

  // ── Modals ─────────────────────────────────────────────────────────────────

  function openModal(modal) {
    S.modal = modal; S.modalBusy = false;
    renderModal();
  }
  function closeModal(force = false) {
    if (S.modalBusy && !force) return;
    S.modal = null; S.modalBusy = false;
    const root = $('#modal-root'); if (root) root.innerHTML = '';
    document.body.classList.remove('modal-open');
  }
  function modalShell({ title, sub = '', eyebrow = '', body, footer = '', size = '' }) {
    return `<div class="modal-backdrop" data-action="modal-backdrop">
      <div class="modal-card ${size}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <div>${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}<h2 id="modal-title">${esc(title)}</h2>${sub ? `<p class="modal-sub">${esc(sub)}</p>` : ''}</div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="Close dialog">${icon('x', 19)}</button>
        </div>
        <div class="modal-body">${body}<div class="form-error" id="modal-error" role="alert"></div></div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  }
  function showModalError(message) {
    const el = $('#modal-error'); if (!el) { toast(message, 'error'); return; }
    el.innerHTML = `${icon('alert', 16)}<span>${esc(message)}</span>`;
    el.classList.add('show');
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function clearModalError() { const el = $('#modal-error'); if (el) { el.classList.remove('show'); el.innerHTML = ''; } }
  function setModalBusy(busy) {
    S.modalBusy = !!busy;
    $$('#modal-root button, #modal-root input, #modal-root select, #modal-root textarea').forEach((el) => { if (busy) { el.dataset.wasDisabled = el.disabled ? '1' : '0'; el.disabled = true; } else if (el.dataset.wasDisabled === '0') el.disabled = false; });
  }
  function openAuthModal(message = '') {
    openModal({ type: 'auth', message });
    setTimeout(() => { const input = $('#auth-pin'); if (input) input.focus(); }, 30);
  }
  function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, eyebrow = 'Please confirm' }) {
    return new Promise((resolve) => {
      openModal({ type: 'confirm', title, message, confirmLabel, cancelLabel, danger, eyebrow, resolve });
      setTimeout(() => { const btn = $('[data-action="confirm-yes"]'); if (btn) btn.focus(); }, 30);
    });
  }
  function renderModal() {
    const root = $('#modal-root'); if (!root) return;
    const m = S.modal;
    if (!m) { root.innerHTML = ''; document.body.classList.remove('modal-open'); return; }
    document.body.classList.add('modal-open');
    let html = '';
    if (m.type === 'confirm') {
      html = modalShell({
        eyebrow: m.eyebrow, title: m.title, size: 'modal-sm',
        body: `<p class="confirm-text">${esc(m.message)}</p>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="confirm-no">${esc(m.cancelLabel)}</button><button type="button" class="btn ${m.danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm-yes">${esc(m.confirmLabel)}</button>`,
      });
    } else if (m.type === 'auth') {
      html = modalShell({
        eyebrow: 'Organizer mode', title: 'Unlock league editing',
        sub: 'Enter the organizer PIN to manage players, teams, schedules and scores. Public views stay open to everyone.',
        body: `<form data-form="auth" novalidate>
          ${m.message ? `<div class="inline-note note-warn">${icon('info', 16)}<span>${esc(m.message)}</span></div>` : ''}
          <label class="field"><span>Organizer PIN</span><input id="auth-pin" name="pin" type="password" inputmode="text" autocomplete="current-password" placeholder="Enter PIN" required maxlength="128" data-autofocus></label>
          <div class="hint-line">${icon('shield', 15)}<span>Locked on this device after you sign out. Writes are protected on the server.</span></div>
        </form>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" form="auth-form-real" class="btn btn-primary" data-action="submit-auth">${icon('unlock', 16)} Unlock</button>`,
      });
      // Put the form id in a simple way (keeps footer buttons outside the form).
      html = html.replace('<form data-form="auth"', '<form id="auth-form-real" data-form="auth"');
    } else if (m.type === 'team') {
      const editing = m.mode === 'edit';
      const team = editing ? teamById(m.teamId) : { name: '', color: TEAM_COLORS[((S.data?.teams || []).length) % TEAM_COLORS.length], active: true, captainId: null, roster: [] };
      const swatches = TEAM_COLORS.map((c) => `<label class="swatch" style="--sw:${c}"><input type="radio" name="color" value="${c}" ${team.color?.toUpperCase() === c ? 'checked' : ''}><span class="sr-only">${c}</span></label>`).join('');
      const captainOpts = `<option value="">No captain yet</option>${(team.roster || []).map((id) => `<option value="${esc(id)}" ${team.captainId === id ? 'selected' : ''}>${esc(playerById(id).name)}</option>`).join('')}`;
      html = modalShell({
        eyebrow: editing ? 'Roster management' : 'New team', title: editing ? 'Edit team' : 'Create a team',
        sub: editing ? 'Rename the team, change its colour or pick a captain from the roster.' : 'Name the team and give it a colour. You can add players to the roster right after.',
        body: `<form id="team-form" data-form="team" novalidate>
          <input type="hidden" name="id" value="${esc(editing ? m.teamId : '')}">
          <label class="field"><span>Team name</span><input name="name" value="${esc(team.name)}" placeholder="e.g. Kitchen Kings" maxlength="40" required autocomplete="off" data-autofocus></label>
          <fieldset class="field"><legend>Team colour</legend><div class="swatches">${swatches}</div></fieldset>
          ${editing ? `<label class="field"><span>Captain</span><select name="captainId">${captainOpts}</select><small>Captains get a crown next to their name on the roster.</small></label>
            <label class="check-row"><input type="checkbox" name="active" ${team.active !== false ? 'checked' : ''}><span><strong>Active team</strong><small>Inactive teams are left out of auto-scheduling.</small></span></label>` : ''}
        </form>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" form="team-form" class="btn btn-primary">${editing ? 'Save team' : 'Create team'}</button>`,
      });
    } else if (m.type === 'player') {
      const editing = m.mode === 'edit';
      const p = editing ? playerById(m.playerId) : { name: '', dupr: '', gender: '', email: '', phone: '', notes: '', active: true };
      const genderOpts = ['', 'F', 'M', 'X'].map((g) => `<option value="${g}" ${String(p.gender || '') === g ? 'selected' : ''}>${g === '' ? 'Prefer not to say' : GENDER_LABELS[g]}</option>`).join('');
      html = modalShell({
        eyebrow: editing ? 'Player profile' : 'Player pool', title: editing ? 'Edit player' : 'Add a player',
        sub: editing ? 'Contact details are only visible while organizer mode is unlocked.' : 'Add players to the league pool. Assign them to a team afterwards — or leave them as free agents for sub duty.',
        body: `<form id="player-form" data-form="player" novalidate>
          <input type="hidden" name="id" value="${esc(editing ? m.playerId : '')}">
          <div class="form-grid">
            <label class="field span-2"><span>Full name</span><input name="name" value="${esc(p.name)}" placeholder="e.g. Jordan Rivera" maxlength="50" required autocomplete="off" data-autofocus></label>
            <label class="field"><span>DUPR rating <small>(optional)</small></span><input name="dupr" type="number" step="0.001" min="0" max="9" value="${p.dupr ?? ''}" placeholder="3.500" inputmode="decimal"></label>
            <label class="field"><span>Gender</span><select name="gender">${genderOpts}</select></label>
            <label class="field"><span>Email <small>(optional)</small></span><input name="email" type="email" value="${esc(p.email || '')}" placeholder="player@email.com" maxlength="120" autocomplete="off"></label>
            <label class="field"><span>Phone <small>(optional)</small></span><input name="phone" type="tel" value="${esc(p.phone || '')}" placeholder="(555) 123-4567" maxlength="40" autocomplete="off"></label>
            <label class="field span-2"><span>Notes <small>(optional)</small></span><textarea name="notes" rows="2" maxlength="300" placeholder="Left-handed, prefers early matches…">${esc(p.notes || '')}</textarea></label>
          </div>
          ${editing ? `<label class="check-row"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}><span><strong>Active player</strong><small>Inactive players are not scheduled or allowed as substitutes, but keep their history.</small></span></label>` : ''}
        </form>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" form="player-form" class="btn btn-primary">${editing ? 'Save player' : 'Add player'}</button>`,
      });
    } else if (m.type === 'sub') {
      const week = weekByNumber(m.weekNumber); const team = teamById(m.teamId);
      const subs = (week?.subs || []).filter((s) => s.teamId === team.id);
      const outTaken = new Set(subs.map((s) => s.outPlayerId));
      const outPlayers = (team.roster || []).filter((id) => !outTaken.has(id) && IDX.players.has(id));
      const inTaken = new Set((week?.subs || []).map((s) => s.inPlayerId));
      const rostered = rosteredPlayerIds();
      const freeAgents = (S.data.players || []).filter((p) => p.active !== false && !rostered.has(p.id) && !inTaken.has(p.id));
      const remaining = Math.max(0, league().maxSubsPerWeek - subs.length);
      const outOpts = outPlayers.map((id) => `<option value="${esc(id)}">${esc(playerById(id).name)}</option>`).join('');
      const inOpts = freeAgents.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.dupr != null ? ` · DUPR ${Number(p.dupr).toFixed(2)}` : ''}</option>`).join('');
      html = modalShell({
        eyebrow: `Week ${week.weekNumber} · ${team.name}`, title: 'Add a substitute',
        sub: 'A substitute covers for a rostered player for this week only. The permanent roster does not change.',
        body: `<form id="sub-form" data-form="sub" novalidate>
          <input type="hidden" name="weekNumber" value="${week.weekNumber}"><input type="hidden" name="teamId" value="${esc(team.id)}">
          ${remaining === 0 || !outPlayers.length || !freeAgents.length
            ? `<div class="inline-note note-warn">${icon('info', 16)}<span>${remaining === 0 ? `${team.name} has used all ${plural(league().maxSubsPerWeek, 'substitute')} allowed this week.` : !outPlayers.length ? 'Every rostered player already has a substitute this week (or the roster is empty).' : 'No free-agent players are available. Add the substitute to the player pool first, or remove them from their team roster.'}</span></div>`
            : `<div class="form-grid">
                <label class="field"><span>Player unavailable</span><select name="outPlayerId" required>${outOpts}</select></label>
                <label class="field"><span>Substitute in</span><select name="inPlayerId" required>${inOpts}</select></label>
              </div>
              <div class="hint-line">${icon('info', 15)}<span>Subs come from active free agents. ${remaining} of ${plural(league().maxSubsPerWeek, 'sub')} still available for ${esc(team.name)} this week.</span></div>`}
        </form>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button>${remaining > 0 && outPlayers.length && freeAgents.length ? `<button type="submit" form="sub-form" class="btn btn-primary btn-lime">${icon('swap', 16)} Assign sub</button>` : ''}`,
      });
    } else if (m.type === 'manual-match') {
      const l = league(); const week = weekByNumber(m.weekNumber); const teams = activeTeams();
      const existing = matchesForWeek(week.weekNumber);
      const busyIds = new Set(existing.flatMap((x) => [x.homeTeamId, x.awayTeamId]));
      const teamOpts = teams.map((t) => `<option value="${esc(t.id)}" ${busyIds.has(t.id) ? 'disabled' : ''}>${esc(t.name)}${busyIds.has(t.id) ? ' · already plays' : ''}</option>`).join('');
      const timeOpts = [...l.timeSlots].sort().map((t, i) => `<option value="${esc(t)}">Round ${i + 1} · ${esc(fmtTime(t))}</option>`).join('');
      const courtOpts = l.courts.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      const freeTeams = teams.filter((t) => !busyIds.has(t.id)).length;
      html = modalShell({
        eyebrow: `Week ${week.weekNumber} · ${fmtDate(week.date, { weekday: true })}`, title: 'Add a match manually',
        sub: 'Use this for make-up matches or matchups that differ from the auto-scheduler. Each team plays at most once per week.',
        body: `<form id="manual-form" data-form="manual-match" novalidate>
          <input type="hidden" name="weekNumber" value="${week.weekNumber}">
          ${freeTeams < 2 ? `<div class="inline-note note-warn">${icon('info', 16)}<span>Every active team already has a match this week. Remove one first to free a team.</span></div>` : ''}
          <div class="form-grid">
            <label class="field"><span>Home team</span><select name="homeTeamId" required>${teamOpts}</select></label>
            <label class="field"><span>Away team</span><select name="awayTeamId" required>${teamOpts}</select></label>
            <label class="field"><span>Start time</span><select name="time" required>${timeOpts}</select></label>
            <label class="field"><span>Court</span><select name="court" required>${courtOpts}</select></label>
          </div>
          <div class="hint-line">${icon('info', 15)}<span>Manual matches do not check player availability. Open availability, then add subs if needed.</span></div>
        </form>`,
        footer: `<button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" form="manual-form" class="btn btn-primary" ${freeTeams < 2 ? 'disabled' : ''}>Add match</button>`,
      });
    }
    root.innerHTML = html;
    if (m.type === 'auth') { const input = $('#auth-pin'); if (input) input.focus(); }
    else if (m.type !== 'confirm') { const first = root.querySelector('[data-autofocus]'); if (first) first.focus(); }
  }

  // ── Wizard ─────────────────────────────────────────────────────────────────

  function defaultWizardDraft() {
    return {
      name: '', season: '', venue: '', startDate: nextMondayISO(), weeks: 8,
      gameType: 'doubles', gamesPerMatch: 3, pointsToWin: 11, winBy: 2, scoringType: 'side-out',
      winPoints: 2, drawPoints: 1, lossPoints: 0,
      minRosterSize: 3, maxRosterSize: 6, minAvailablePerTeam: 2, maxSubsPerWeek: 2,
      courts: ['Court 1', 'Court 2'], timeSlots: ['18:30'],
    };
  }
  function wizardFromLeague(l, mode = 'setup') {
    return {
      mode, step: 0,
      draft: {
        name: l.name, season: l.season || '', venue: l.venue || '', startDate: l.startDate, weeks: l.weeks,
        gameType: l.gameType, gamesPerMatch: l.gamesPerMatch, pointsToWin: l.pointsToWin, winBy: l.winBy, scoringType: l.scoringType,
        winPoints: l.winPoints, drawPoints: l.drawPoints, lossPoints: l.lossPoints,
        minRosterSize: l.minRosterSize, maxRosterSize: l.maxRosterSize, minAvailablePerTeam: l.minAvailablePerTeam, maxSubsPerWeek: l.maxSubsPerWeek,
        courts: [...(l.courts || [])], timeSlots: [...(l.timeSlots || [])],
      },
    };
  }
  function ensureWizard() {
    const l = league();
    if (!l) { if (!S.wizard || S.wizard.mode !== 'create') S.wizard = { mode: 'create', step: 0, draft: defaultWizardDraft() }; return S.wizard; }
    if (!S.admin) return null;
    if (!S.wizard || S.wizard.mode !== 'setup') S.wizard = wizardFromLeague(l, 'setup');
    return S.wizard;
  }
  function ppgOf(gameType) { return gameType === 'singles' ? 1 : 2; }
  function syncWizardDraft() {
    if (!S.wizard) return;
    for (const el of $$('[data-wizard-field]')) {
      const key = el.dataset.wizardField;
      if (el.type === 'radio') { if (el.checked) S.wizard.draft[key] = el.value; continue; }
      if (el.dataset.kind === 'int') { S.wizard.draft[key] = el.value === '' ? '' : Number(el.value); }
      else S.wizard.draft[key] = el.value;
    }
    // Keep dependent requirements sensible while typing.
    const d = S.wizard.draft; const ppg = ppgOf(d.gameType);
    if (Number(d.minRosterSize) < ppg) d.minRosterSize = ppg;
    if (Number(d.maxRosterSize) < Number(d.minRosterSize)) d.maxRosterSize = Number(d.minRosterSize);
    if (Number(d.minAvailablePerTeam) < ppg) d.minAvailablePerTeam = ppg;
    if (Number(d.minAvailablePerTeam) > Number(d.minRosterSize)) d.minAvailablePerTeam = Number(d.minRosterSize);
  }
  function wizardPreviewText(d) {
    const weeks = Number(d.weeks);
    if (!isValidISODate(d.startDate) || !Number.isInteger(weeks) || weeks < 1) return 'Choose a start date and number of weeks to preview the season.';
    const end = addDaysISO(d.startDate, (weeks - 1) * 7);
    const dayName = parseDate(d.startDate).toLocaleDateString('en-US', { weekday: 'long' });
    return `${plural(weeks, 'weekly league night')} · ${dayName}s · ${fmtDate(d.startDate, { weekday: true, year: true })} → ${fmtDate(end, { weekday: true, year: true })}`;
  }
  function updateWizardPreview() {
    if (!S.wizard) return;
    const el = $('#wizard-preview'); if (el) el.innerHTML = `${icon('calendar', 16)}<span>${esc(wizardPreviewText(S.wizard.draft))}</span>`;
    const slots = $('#wizard-slot-count');
    if (slots) { const d = S.wizard.draft; slots.textContent = `${Math.max(0, d.courts.length)} court${d.courts.length === 1 ? '' : 's'} × ${Math.max(0, d.timeSlots.length)} start time${d.timeSlots.length === 1 ? '' : 's'} = ${d.courts.length * d.timeSlots.length} match slots each week`; }
  }
  function validateWizardStep(step) {
    const d = S.wizard.draft;
    if (step === 0) {
      if (!String(d.name || '').trim()) return 'Give your league a name to continue.';
      if (String(d.name).trim().length > 80) return 'League name must be 80 characters or fewer.';
      if (!isValidISODate(d.startDate)) return 'Pick a valid first league night.';
      if (!Number.isInteger(Number(d.weeks)) || Number(d.weeks) < 1 || Number(d.weeks) > 30) return 'Number of weeks must be a whole number from 1 to 30.';
    }
    if (step === 1) {
      if (!Number.isInteger(Number(d.gamesPerMatch)) || Number(d.gamesPerMatch) < 1 || Number(d.gamesPerMatch) > 15) return 'Games per team each week must be between 1 and 15.';
      if (!Number.isInteger(Number(d.pointsToWin)) || Number(d.pointsToWin) < 5 || Number(d.pointsToWin) > 99) return 'Points to win must be a whole number from 5 to 99.';
      if (![1, 2, 3, 4, 5].includes(Number(d.winBy))) return 'Win by must be between 1 and 5.';
      for (const [key, label] of [['winPoints', 'Win points'], ['drawPoints', 'Draw points'], ['lossPoints', 'Loss points']]) {
        if (!Number.isInteger(Number(d[key])) || Number(d[key]) < 0 || Number(d[key]) > 100) return `${label} must be a whole number from 0 to 100.`;
      }
    }
    if (step === 2) {
      const ppg = ppgOf(d.gameType);
      const minR = Number(d.minRosterSize); const maxR = Number(d.maxRosterSize); const minA = Number(d.minAvailablePerTeam); const subs = Number(d.maxSubsPerWeek);
      if (!Number.isInteger(minR) || minR < ppg || minR > 30) return `Minimum roster size must be at least ${ppg} and no more than 30.`;
      if (!Number.isInteger(maxR) || maxR < minR || maxR > 30) return 'Maximum roster size must be at least the minimum and no more than 30.';
      if (!Number.isInteger(minA) || minA < ppg || minA > minR) return `Minimum available per match must be between ${ppg} and the minimum roster size (${minR}).`;
      if (!Number.isInteger(subs) || subs < 0 || subs > 10) return 'Maximum subs per team per week must be between 0 and 10.';
      if (!Array.isArray(d.courts) || !d.courts.length) return 'Add at least one court.';
      if (!Array.isArray(d.timeSlots) || !d.timeSlots.length) return 'Add at least one start time.';
    }
    return null;
  }
  function validateWholeWizard() {
    for (let i = 0; i < 3; i += 1) { const err = validateWizardStep(i); if (err) return { step: i, message: err }; }
    return null;
  }
  function showWizardError(message) {
    const el = $('#wizard-error'); if (el) { el.innerHTML = message ? `${icon('alert', 16)}<span>${esc(message)}</span>` : ''; el.classList.toggle('show', !!message); }
  }
  function buildLeaguePayload(d) {
    return {
      name: String(d.name || '').trim(), season: String(d.season || '').trim(), venue: String(d.venue || '').trim(),
      startDate: d.startDate, weeks: Number(d.weeks),
      gameType: d.gameType, gamesPerMatch: Number(d.gamesPerMatch), pointsToWin: Number(d.pointsToWin), winBy: Number(d.winBy), scoringType: d.scoringType,
      winPoints: Number(d.winPoints), drawPoints: Number(d.drawPoints), lossPoints: Number(d.lossPoints),
      minRosterSize: Number(d.minRosterSize), maxRosterSize: Number(d.maxRosterSize), minAvailablePerTeam: Number(d.minAvailablePerTeam), maxSubsPerWeek: Number(d.maxSubsPerWeek),
      courts: (d.courts || []).map((c) => String(c).trim()).filter(Boolean), timeSlots: [...(d.timeSlots || [])].sort(),
    };
  }

  function renderWizard() {
    const w = S.wizard; if (!w) return '';
    const d = w.draft; const step = w.step; const editing = w.mode === 'setup';
    const stepper = STEP_LABELS.map((label, i) => `<button type="button" class="step-dot ${i === step ? 'is-active' : ''} ${i < step ? 'is-done' : ''}" data-action="wizard-step" data-step="${i}" ${i === step ? 'aria-current="step"' : ''}><span class="step-num">${i < step ? icon('check', 14) : i + 1}</span><span class="step-label">${esc(label)}</span></button>`).join('<span class="step-line" aria-hidden="true"></span>');
    let body = '';
    if (step === 0) {
      body = `<div class="form-grid">
        <label class="field span-2"><span>League name <em>*</em></span><input data-wizard-field="name" value="${esc(d.name)}" placeholder="e.g. Thursday Night Dinks" maxlength="80" autocomplete="off" data-autofocus></label>
        <label class="field"><span>Season label</span><input data-wizard-field="season" value="${esc(d.season)}" placeholder="e.g. Winter 2027" maxlength="60" autocomplete="off"></label>
        <label class="field"><span>Venue <small>(optional)</small></span><input data-wizard-field="venue" value="${esc(d.venue)}" placeholder="e.g. Riverside Rec Center" maxlength="100" autocomplete="off"></label>
        <label class="field"><span>First league night <em>*</em></span><input type="date" data-wizard-field="startDate" value="${esc(d.startDate)}"></label>
        <label class="field"><span>Number of weeks <em>*</em></span><input type="number" data-wizard-field="weeks" data-kind="int" min="1" max="30" step="1" value="${esc(d.weeks)}"><small>One league night every 7 days from the start date.</small></label>
      </div>
      <div class="wizard-preview" id="wizard-preview">${icon('calendar', 16)}<span>${esc(wizardPreviewText(d))}</span></div>`;
    } else if (step === 1) {
      const pointOptions = [11, 15, 21].map((n) => `<button type="button" class="quick-pill ${Number(d.pointsToWin) === n ? 'is-active' : ''}" data-action="wizard-quick-points" data-value="${n}">${n}</button>`).join('');
      const gamesOpts = Array.from({ length: 15 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${Number(d.gamesPerMatch) === n ? 'selected' : ''}>${plural(n, 'game')} each week</option>`).join('');
      const winByOptions = [1, 2].map((n) => `<label class="segment-opt"><input type="radio" name="winBy" data-wizard-field="winBy" value="${n}" ${Number(d.winBy) === n ? 'checked' : ''}><span>Win by ${n}</span></label>`).join('');
      body = `<div class="form-grid">
        <fieldset class="field span-2"><legend>Game type</legend>
          <div class="choice-grid two">
            <label class="choice-card ${d.gameType === 'doubles' ? 'is-selected' : ''}"><input type="radio" name="gameType" data-wizard-field="gameType" value="doubles" ${d.gameType === 'doubles' ? 'checked' : ''}><span class="choice-icon">${icon('users', 22)}</span><span><strong>Doubles</strong><small>2 players per side, bigger teams rotate in</small></span></label>
            <label class="choice-card ${d.gameType === 'singles' ? 'is-selected' : ''}"><input type="radio" name="gameType" data-wizard-field="gameType" value="singles" ${d.gameType === 'singles' ? 'checked' : ''}><span class="choice-icon">${icon('user', 22)}</span><span><strong>Singles</strong><small>1 player per side, ladders and singles play</small></span></label>
          </div>
        </fieldset>
        <label class="field"><span>Games per team each week</span><select data-wizard-field="gamesPerMatch" data-kind="int">${gamesOpts}</select><small>Your team plays one match each week; this is how many games are in that match (each game has its own lineup and score).</small></label>
        <fieldset class="field"><legend>Win by</legend><div class="segment">${winByOptions}</div><small>Typical pickleball games are won by 2.</small></fieldset>
        <label class="field"><span>Points to win a game</span><div class="input-with-pills"><input type="number" data-wizard-field="pointsToWin" data-kind="int" min="5" max="99" step="1" value="${esc(d.pointsToWin)}"><div class="quick-pills">${pointOptions}</div></div><small>Use the quick picks or enter a custom target.</small></label>
        <fieldset class="field"><legend>Scoring style</legend>
          <div class="segment stacked">
            <label class="segment-opt"><input type="radio" name="scoringType" data-wizard-field="scoringType" value="side-out" ${d.scoringType === 'side-out' ? 'checked' : ''}><span><strong>Side-out</strong><small>Only the serving side can score</small></span></label>
            <label class="segment-opt"><input type="radio" name="scoringType" data-wizard-field="scoringType" value="rally" ${d.scoringType === 'rally' ? 'checked' : ''}><span><strong>Rally</strong><small>Every rally earns a point</small></span></label>
          </div>
        </fieldset>
        <fieldset class="field span-2"><legend>Team standings points</legend>
          <div class="points-grid">
            <label class="field"><span>For a win</span><input type="number" data-wizard-field="winPoints" data-kind="int" min="0" max="100" step="1" value="${esc(d.winPoints)}"></label>
            <label class="field"><span>For a draw</span><input type="number" data-wizard-field="drawPoints" data-kind="int" min="0" max="100" step="1" value="${esc(d.drawPoints)}"></label>
            <label class="field"><span>For a loss</span><input type="number" data-wizard-field="lossPoints" data-kind="int" min="0" max="100" step="1" value="${esc(d.lossPoints)}"></label>
          </div>
          <small>A match is won by taking more games than the opponent. Level game records are a draw.</small>
        </fieldset>
      </div>`;
    } else if (step === 2) {
      const ppg = ppgOf(d.gameType);
      const courts = (d.courts || []).map((c, i) => `<span class="chip-token">${icon('map-pin', 14)}<span>${esc(c)}</span><button type="button" data-action="wizard-remove-court" data-index="${i}" aria-label="Remove ${esc(c)}">${icon('x', 13)}</button></span>`).join('');
      const times = (d.timeSlots || []).map((t, i) => `<span class="chip-token">${icon('clock', 14)}<span>${fmtTime(t)}</span><button type="button" data-action="wizard-remove-time" data-index="${i}" aria-label="Remove ${fmtTime(t)}">${icon('x', 13)}</button></span>`).join('');
      body = `<div class="form-grid">
        <label class="field"><span>Minimum roster size</span><input type="number" data-wizard-field="minRosterSize" data-kind="int" min="${ppg}" max="30" step="1" value="${esc(d.minRosterSize)}"><small>Teams below this size are not scheduled.</small></label>
        <label class="field"><span>Maximum roster size</span><input type="number" data-wizard-field="maxRosterSize" data-kind="int" min="${ppg}" max="30" step="1" value="${esc(d.maxRosterSize)}"><small>Adding players stops at this limit.</small></label>
        <label class="field"><span>Minimum available per match</span><input type="number" data-wizard-field="minAvailablePerTeam" data-kind="int" min="${ppg}" max="30" step="1" value="${esc(d.minAvailablePerTeam)}"><small>A team needs this many available players (including subs) to be scheduled. Minimum ${ppg} for ${d.gameType}.</small></label>
        <label class="field"><span>Max subs per team / week</span><input type="number" data-wizard-field="maxSubsPerWeek" data-kind="int" min="0" max="10" step="1" value="${esc(d.maxSubsPerWeek)}"><small>Set to 0 to turn weekly substitutions off.</small></label>
        <fieldset class="field span-2"><legend>Courts</legend>
          <div class="chip-editor"><div class="chip-list">${courts || '<span class="muted">No courts yet.</span>'}</div>
            <div class="chip-add"><input id="wizard-court-input" type="text" placeholder="e.g. Court 3" maxlength="40" autocomplete="off"><button type="button" class="btn btn-sm btn-outline" data-action="wizard-add-court">${icon('plus', 15)} Add court</button></div>
          </div>
        </fieldset>
        <fieldset class="field span-2"><legend>Start times</legend>
          <div class="chip-editor"><div class="chip-list">${times || '<span class="muted">No start times yet.</span>'}</div>
            <div class="chip-add"><input id="wizard-time-input" type="time" step="900" value="19:00"><button type="button" class="btn btn-sm btn-outline" data-action="wizard-add-time">${icon('plus', 15)} Add time</button></div>
          </div>
          <small id="wizard-slot-count" class="slot-count">${Math.max(0, d.courts.length)} court${d.courts.length === 1 ? '' : 's'} × ${Math.max(0, d.timeSlots.length)} start time${d.timeSlots.length === 1 ? '' : 's'} = ${d.courts.length * d.timeSlots.length} match slots each week</small>
        </fieldset>
      </div>`;
    } else {
      const endDate = addDaysISO(d.startDate, (Math.max(1, Number(d.weeks)) - 1) * 7);
      body = `<div class="review-groups">
        <section class="review-card"><div class="review-head"><h3>League basics</h3><button type="button" class="link-btn" data-action="wizard-step" data-step="0">Edit</button></div>
          <dl class="review-dl"><div><dt>Name</dt><dd>${esc(d.name)}</dd></div><div><dt>Season</dt><dd>${esc(d.season || '—')}</dd></div><div><dt>Venue</dt><dd>${esc(d.venue || '—')}</dd></div><div><dt>Season dates</dt><dd>${fmtDate(d.startDate, { weekday: true, year: true })} → ${fmtDate(endDate, { weekday: true, year: true })} · ${plural(Number(d.weeks), 'week')}</dd></div></dl></section>
        <section class="review-card"><div class="review-head"><h3>Format & scoring</h3><button type="button" class="link-btn" data-action="wizard-step" data-step="1">Edit</button></div>
          <dl class="review-dl"><div><dt>Game format</dt><dd>${d.gameType === 'singles' ? 'Singles' : 'Doubles'} · ${plural(Number(d.gamesPerMatch), 'game')} per team each week</dd></div><div><dt>Scoring</dt><dd>${Number(d.pointsToWin)} points, win by ${d.winBy} · ${d.scoringType === 'rally' ? 'Rally' : 'Side-out'} scoring</dd></div><div><dt>Team points</dt><dd>Win ${d.winPoints} · Draw ${d.drawPoints} · Loss ${d.lossPoints}</dd></div></dl></section>
        <section class="review-card"><div class="review-head"><h3>Rosters & schedule</h3><button type="button" class="link-btn" data-action="wizard-step" data-step="2">Edit</button></div>
          <dl class="review-dl"><div><dt>Roster size</dt><dd>${d.minRosterSize}–${d.maxRosterSize} players per team</dd></div><div><dt>Match readiness</dt><dd>At least ${d.minAvailablePerTeam} available per team · up to ${plural(Number(d.maxSubsPerWeek), 'sub')} per team each week</dd></div><div><dt>Courts</dt><dd>${esc((d.courts || []).join(', ') || '—')}</dd></div><div><dt>Start times</dt><dd>${esc((d.timeSlots || []).map(fmtTime).join(', ') || '—')}</dd></div></dl></section>
      </div>
      <div class="inline-note note-ok">${icon('sparkles', 16)}<span>${editing ? 'Saving updates the league rules. Changes that would break scheduled matches are blocked.' : 'You can change every one of these settings later. Next, add players and build your teams.'}</span></div>`;
    }
    const footLeft = step > 0 ? `<button type="button" class="btn btn-ghost" data-action="wizard-back">${icon('arrow-left', 16)} Back</button>` : `<span class="wizard-foot-hint">${editing ? 'Editing league settings' : 'Takes about a minute'}</span>`;
    const primary = step < 3
      ? `<button type="button" class="btn btn-primary" data-action="wizard-next">Continue ${icon('arrow-right', 16)}</button>`
      : `<button type="submit" form="league-wizard-form" class="btn btn-lime" data-submit-wizard>${icon(editing ? 'check' : 'sparkles', 17)} ${editing ? 'Save league settings' : 'Create league'}</button>`;
    return `<section class="wizard-card" aria-label="League setup wizard">
      <div class="wizard-top"><div class="wizard-stepper">${stepper}</div></div>
      <form id="league-wizard-form" data-form="wizard" novalidate>
        <div class="wizard-body">
          <div class="wizard-step-head"><p class="eyebrow">Step ${step + 1} of 4</p><h2>${esc(STEP_LABELS[step])}</h2><p>${step === 0 ? 'Name the league and choose when league night happens.' : step === 1 ? 'Decide how matches are played and how team standings points are earned.' : step === 2 ? 'Set team requirements, weekly subs, courts and start times.' : 'Give everything a once-over before going live.'}</p></div>
          ${body}
          <div class="form-error" id="wizard-error" role="alert"></div>
        </div>
        <div class="wizard-foot">${footLeft}${primary}</div>
      </form>
    </section>`;
  }

  // ── Onboarding (no league yet) ─────────────────────────────────────────────

  function renderLockedOnboarding() {
    return `<section class="locked-panel">
      <div class="lock-badge">${icon('lock', 26)}</div>
      <p class="eyebrow">Organizer access</p>
      <h2>Unlock to set up your league</h2>
      <p>This league hasn't been created yet. If you're the organizer, enter your PIN to open the setup wizard. Players and fans will see schedules, results and standings here once league night starts.</p>
      <button type="button" class="btn btn-lime btn-lg" data-action="open-auth">${icon('unlock', 18)} Organizer sign in</button>
      <p class="fine-print">${icon('shield', 14)} The PIN is checked by your AWS-hosted API — never stored in this page.</p>
    </section>`;
  }

  function renderOnboarding() {
    const adminBlock = S.admin ? (ensureWizard(), renderWizard()) : renderLockedOnboarding();
    return `<div class="onboarding">
      <header class="onboarding-top">
        <a class="brand brand-onboarding" href="#/home">${brandMark(38)}${logoWord(true)}</a>
        <div class="onboarding-top-right">${adminChip()}</div>
      </header>
      <main class="onboarding-main">
        <section class="onboarding-hero">
          <div class="hero-copy">
            <p class="eyebrow on-dark">Pickleball league HQ</p>
            <h1>League night,<br><span class="text-lime">handled.</span></h1>
            <p class="hero-lede">Set the rules, build bigger teams, let availability drive the weekly schedule, score from the court and watch every standing update live.</p>
            <div class="hero-feature-list">
              <div class="hero-feature">${icon('calendar', 18)}<span><strong>Weekly auto-schedule</strong><small>Pairs teams that have enough available players — no rematches, fair byes, court and time slots filled.</small></span></div>
              <div class="hero-feature">${icon('target', 18)}<span><strong>Courtside scoring</strong><small>Tap-to-score games with rotating lineups for teams of 3, 4 or more. Works on any phone.</small></span></div>
              <div class="hero-feature">${icon('trophy', 18)}<span><strong>Two-way standings</strong><small>Team points plus individual game records for every player, including weekly subs.</small></span></div>
              <div class="hero-feature">${icon('swap', 18)}<span><strong>Smart roster moves</strong><small>Mark players out, assign a sub for one week only, or change the roster for the long term.</small></span></div>
            </div>
            <div class="hero-court-art" aria-hidden="true">
              <svg viewBox="0 0 520 150" preserveAspectRatio="none"><g fill="none" stroke="rgba(200,241,53,.28)" stroke-width="1.5"><rect x="10" y="10" width="500" height="130" rx="4"/><path d="M10 65h500M10 85h500M150 10v130M370 10v130M150 65h220M150 85h220"/></g><circle cx="455" cy="116" r="7" fill="#C8F135" opacity=".9"/><circle cx="430" cy="44" r="4" fill="#C8F135" opacity=".5"/></svg>
            </div>
          </div>
          <div class="onboarding-panel">${adminBlock}</div>
        </section>
      </main>
      <footer class="onboarding-foot"><span>${icon('cloud', 15)} Data lives in AWS · DynamoDB + Lambda</span><span>${icon('shield', 15)} Public standings, private editing</span></footer>
    </div>`;
  }

  // ── Match, standings and view helpers ──────────────────────────────────────

  const STORAGE_LABEL = { dynamodb: 'AWS DynamoDB', file: 'Local JSON store' };
  const ACTIVITY_ICONS = { league: 'settings', player: 'user', team: 'users', roster: 'user-plus', sub: 'swap', schedule: 'calendar', result: 'trophy' };
  const draftKey = (id) => `dinkleague_draft_${id}`;

  function summaryOf(match) {
    let home = 0; let away = 0;
    for (const g of match?.games || []) {
      if (Number(g.homeScore) > Number(g.awayScore)) home += 1;
      else if (Number(g.awayScore) > Number(g.homeScore)) away += 1;
    }
    return { home, away, winner: home > away ? 'home' : away > home ? 'away' : 'draw' };
  }
  function isGameValid(g) {
    const l = league(); if (!l || !g) return false;
    const h = Number(g.homeScore); const a = Number(g.awayScore);
    if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || a < 0 || h === a) return false;
    const w = Math.max(h, a); const lo = Math.min(h, a);
    return w >= l.pointsToWin && w - lo >= l.winBy;
  }
  function playerDeleteReason(id) {
    const team = (S.data.teams || []).find((t) => (t.roster || []).includes(id));
    if (team) return `on ${team.name}'s roster`;
    const subWeek = (S.data.weeks || []).find((w) => (w.subs || []).some((s) => s.outPlayerId === id || s.inPlayerId === id));
    if (subWeek) return `assigned as a substitute in Week ${subWeek.weekNumber}`;
    const inMatch = (S.data.matches || []).some((m) => (m.games || []).some((g) => (g.homePlayers || []).includes(id) || (g.awayPlayers || []).includes(id)));
    if (inMatch) return 'in recorded match lineups';
    return '';
  }
  function pickNextWeek() {
    const weeks = S.data?.weeks || []; if (!weeks.length) return null;
    const today = todayISO();
    const current = weeks.find((w) => w.date <= today && addDaysISO(w.date, 6) >= today);
    return current || weeks.find((w) => w.date >= today) || weeks[weeks.length - 1];
  }
  function resolveScheduleWeek() {
    const weeks = S.data?.weeks || []; if (!weeks.length) return null;
    const chosen = weeks.find((w) => w.weekNumber === Number(S.scheduleWeek));
    if (chosen) return chosen;
    const today = todayISO();
    const current = weeks.find((w) => w.date <= today && addDaysISO(w.date, 6) >= today);
    if (current) return current;
    const withGames = weeks.find((w) => matchesForWeek(w.weekNumber).some((m) => m.status !== 'final'));
    return withGames || weeks.find((w) => w.date >= today) || weeks[weeks.length - 1];
  }

  function statCard(iconName, label, value, sub, href) {
    return `<a class="stat-card" href="${href}">
      <div class="stat-top"><span class="stat-icon">${icon(iconName, 19)}</span><span class="stat-label">${esc(label)}</span>${icon('arrow-right', 15, 'stat-arrow')}</div>
      <div class="stat-value ${String(value).length > 9 ? 'is-text' : ''}">${esc(value)}</div>
      <p class="stat-sub">${esc(sub)}</p>
    </a>`;
  }

  function matchRoundNumber(m) {
    const l = league();
    const slots = [...(l?.timeSlots || [])].sort();
    const idx = slots.indexOf(m.time);
    if (idx >= 0) return idx + 1;
    const stored = Number(m.round);
    return Number.isInteger(stored) && stored > 0 ? stored : 1;
  }

  function groupMatchesByRound(matches) {
    const l = league();
    const slots = [...(l?.timeSlots || [])].sort();
    const courts = l?.courts || [];
    const courtRank = (court) => { const i = courts.indexOf(court); return i < 0 ? 999 : i; };
    const timeRank = (time) => { const i = slots.indexOf(time); return i < 0 ? 999 : i; };
    const groups = new Map();
    for (const m of matches || []) {
      const round = matchRoundNumber(m);
      if (!groups.has(round)) groups.set(round, { round, time: m.time, matches: [] });
      groups.get(round).matches.push(m);
    }
    return [...groups.values()]
      .sort((a, b) => timeRank(a.time) - timeRank(b.time) || a.round - b.round)
      .map((g) => ({
        ...g,
        matches: g.matches.slice().sort((a, b) => courtRank(a.court) - courtRank(b.court) || String(a.court).localeCompare(String(b.court))),
      }));
  }

  function renderRoundGroups(matches, label = 'Rounds') {
    const groups = groupMatchesByRound(matches);
    if (!groups.length) return '';
    return `<div class="round-list" aria-label="${esc(label)}">${groups.map((g) => {
      const finals = g.matches.filter((m) => m.status === 'final').length;
      const allFinal = finals === g.matches.length;
      const courts = g.matches.map((m) => m.court).join(', ');
      return `<section class="round-block" aria-label="Round ${g.round} · ${esc(fmtTime(g.time))}">
        <header class="round-head">
          <div class="round-title">
            <span class="round-badge">Round ${g.round}</span>
            <span class="round-time">${icon('clock', 14)} ${esc(fmtTime(g.time))}</span>
            <span class="round-courts">${icon('map-pin', 14)} ${esc(plural(g.matches.length, 'match', 'matches'))} · ${esc(courts)}</span>
          </div>
          <span class="round-progress ${allFinal ? 'is-done' : ''}">${allFinal ? `${icon('check', 12)} All final` : `${finals}/${g.matches.length} final`}</span>
        </header>
        <div class="match-list">${g.matches.map(matchCard).join('')}</div>
      </section>`;
    }).join('')}</div>`;
  }

  function matchCard(m) {
    const homeTeam = teamById(m.homeTeamId); const awayTeam = teamById(m.awayTeamId);
    const final = m.status === 'final'; const sum = summaryOf(m); const winner = sum.winner; const l = league();
    const totalGames = l?.gamesPerMatch || 1;
    const started = (m.games || []).filter((g) => g.homePlayers.length || g.awayPlayers.length || g.homeScore || g.awayScore).length;
    return `<article class="match-card ${final ? 'is-final' : ''}">
      <div class="match-when">
        <span class="match-time">${esc(fmtTime(m.time))}</span>
        <span class="match-court">${icon('map-pin', 13)} ${esc(m.court)}</span>
      </div>
      <div class="match-body">
        <div class="match-teams">
          <div class="match-team ${final && winner === 'home' ? 'is-winner' : ''}">${teamDot(homeTeam)}<span class="match-team-name">${esc(homeTeam.name)}</span>${final && winner === 'home' ? `<span class="win-check">${icon('check', 13)}</span>` : ''}</div>
          <div class="match-team ${final && winner === 'away' ? 'is-winner' : ''}">${teamDot(awayTeam)}<span class="match-team-name">${esc(awayTeam.name)}</span>${final && winner === 'away' ? `<span class="win-check">${icon('check', 13)}</span>` : ''}</div>
        </div>
        <div class="match-detail">
          ${final
            ? `<div class="match-result"><strong>${sum.home}–${sum.away}</strong><small>${winner === 'draw' ? 'draw · games' : 'games won'}</small></div>
               <div class="match-game-scores">${(m.games || []).map((g, i) => `<span class="game-score-chip ${isGameValid(g) ? '' : 'is-warn'}" title="Game ${i + 1}">${g.homeScore}–${g.awayScore}</span>`).join('')}</div>`
            : `<div class="match-scheduled-note">${started ? `${icon('pencil', 13)} Draft saved · ${started} of ${totalGames} game${totalGames === 1 ? '' : 's'} started` : `${icon('clock', 13)} No scores recorded yet`}</div>`}
        </div>
      </div>
      <div class="match-side">
        ${statusPill(m.status)}
        <div class="match-side-actions">
          <a class="btn btn-sm ${final ? 'btn-outline' : 'btn-primary'}" href="#/score/${esc(m.id)}">${icon(final ? 'list' : 'play', 14)} ${final ? 'Result' : (canManage() ? 'Score' : 'Open')}</a>
          ${canManage() && !final ? `<button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-match" data-id="${esc(m.id)}" title="Remove match" aria-label="Remove match ${esc(homeTeam.name)} vs ${esc(awayTeam.name)}">${icon('trash', 15)}</button>` : ''}
        </div>
      </div>
    </article>`;
  }

  // ── App shell ──────────────────────────────────────────────────────────────

  const NAV_ITEMS = [
    { id: 'home', label: 'Home', icon: 'home', href: '#/home' },
    { id: 'schedule', label: 'Schedule', icon: 'calendar', href: '#/schedule' },
    { id: 'courtside', label: 'Courtside', icon: 'target', href: '#/courtside' },
    { id: 'standings', label: 'Standings', icon: 'trophy', href: '#/standings' },
    { id: 'teams', label: 'Teams', icon: 'users', href: '#/teams' },
    { id: 'players', label: 'Players', icon: 'user', href: '#/players' },
    { id: 'leagues', label: 'Leagues', icon: 'folders', href: '#/leagues' },
    { id: 'setup', label: 'Setup', icon: 'settings', href: '#/setup' },
  ];

  function championRecord(ch) {
    if (!ch) return '';
    const parts = [plural(ch.points, 'pt'), `${ch.wins}W–${ch.losses}L${ch.draws ? `–${ch.draws}D` : ''}`];
    if (ch.played != null) parts.push(plural(ch.played, 'match', 'matches'));
    if (ch.gameWins != null) parts.push(`${ch.gameWins}–${ch.gameLosses} games`);
    return parts.join(' · ');
  }

  function renderArchivedBanner() {
    const l = league(); if (!l || l.status !== 'archived') return '';
    const ch = l.champion;
    const ended = l.endedAt ? fmtDate(new Date(l.endedAt).toISOString().slice(0, 10), { year: true }) : '';
    return `<section class="champion-banner panel" role="status">
      <span class="champion-mark" aria-hidden="true">${icon('trophy', 24)}</span>
      <div class="champion-copy">
        <p class="eyebrow">Season ended${ended ? ` · ${esc(ended)}` : ''} · Archived league</p>
        ${ch
          ? `<h2>${esc(ch.name)} <span class="champion-crown">${icon('crown', 17)} season champion</span></h2>
             <p class="muted small">${esc(l.name)}${l.season ? ` · ${esc(l.season)}` : ''} · ${esc(championRecord(ch))}</p>`
          : `<h2>Season ended</h2><p class="muted small">No final matches were recorded, so no champion was crowned.</p>`}
      </div>
      <div class="champion-actions">
        ${S.admin ? `<button type="button" class="btn btn-sm btn-outline" data-action="reopen-season">${icon('rotate', 15)} Reopen season</button>` : ''}
        <button type="button" class="btn btn-sm btn-primary" data-action="new-league">${icon('plus', 15)} New league</button>
      </div>
    </section>`;
  }

  function renderShell(viewHtml) {
    const l = league();
    const active = S.route.name === 'new-league' ? 'leagues' : S.route.name;
    const readyCount = (S.data.matches || []).filter((m) => m.status !== 'final').length;
    const badges = {
      courtside: readyCount || '', teams: activeTeams().length || '', players: (S.data.players || []).length || '',
    };
    const link = (it, cls) => `<a class="${cls} ${active === it.id ? 'is-active' : ''}" href="${it.href}" ${active === it.id ? 'aria-current="page"' : ''}>${icon(it.icon, 18)}<span>${it.label}</span>${badges[it.id] !== '' && badges[it.id] != null ? `<span class="nav-badge">${badges[it.id]}</span>` : ''}</a>`;
    const storage = STORAGE_LABEL[S.data.meta?.storage] || 'Cloud storage';
    return `<div class="app-shell">
      <aside class="sidebar">
        <a class="brand brand-side" href="#/home" aria-label="DinkLeague home">${brandMark(38)}${logoWord(true)}</a>
        <a class="side-league" href="#/leagues" title="Switch league or start a new one">
          <span class="side-league-mark" aria-hidden="true">${icon(l.status === 'archived' ? 'archive' : 'trophy', 16)}</span>
          <div><strong>${esc(l.name)}</strong><small>${esc([l.season, l.status === 'archived' ? 'Season ended' : `${l.weeks} weeks`].filter(Boolean).join(' · '))}</small></div>
          <span class="side-league-switch" aria-hidden="true">${icon('swap', 14)}</span>
        </a>
        <nav class="side-nav" aria-label="Main navigation">${NAV_ITEMS.map((it) => link(it, 'side-link')).join('')}</nav>
        <div class="side-foot">
          <div class="storage-chip" title="Where league data is stored">${icon('cloud', 15)}<span>${esc(storage)}</span></div>
          ${adminChip()}
        </div>
      </aside>
      <div class="app-main">
        <header class="mobile-top">
          <a class="brand" href="#/home" aria-label="DinkLeague home">${brandMark(32)}${logoWord()}</a>
          ${adminChip()}
        </header>
        <nav class="mobile-nav" aria-label="Main navigation">${NAV_ITEMS.map((it) => link(it, 'mobile-link')).join('')}</nav>
        <main class="page" id="main">${renderArchivedBanner()}${viewHtml}</main>
      </div>
    </div>`;
  }

  function renderLoadError() {
    return `<div class="fatal-wrap">
      <div class="panel fatal-card">
        <div class="empty-icon">${icon('alert', 30)}</div>
        <h1>Can't reach the league</h1>
        <p>${esc(S.loadError || 'The league server did not respond.')}</p>
        <p class="muted small">API endpoint: <code>${esc(API_BASE)}</code></p>
        <div class="empty-actions"><button type="button" class="btn btn-primary" data-action="refresh-data">${icon('refresh', 16)} Try again</button></div>
      </div>
    </div>`;
  }

  function render() {
    const app = $('#app'); if (!app || !S.booted) return;
    document.body.dataset.route = S.route.name;
    if (S.loadError && !S.data) { document.title = 'Connection problem · DinkLeague'; app.innerHTML = renderLoadError(); return; }
    if (S.route.name === 'score') {
      if (!S.scoring || S.scoring.matchId !== S.route.id) openScoring(S.route.id);
      document.title = 'Scoring console · DinkLeague';
      app.innerHTML = renderScoring();
      return;
    }
    S.scoring = null;
    if (!league()) { document.title = 'DinkLeague · Pickleball league HQ'; app.innerHTML = renderOnboarding(); return; }
    const views = { home: renderHome, schedule: renderSchedule, courtside: renderCourtside, standings: renderStandings, teams: renderTeams, players: renderPlayers, setup: renderSetup, leagues: renderLeagues, 'new-league': renderNewLeague };
    const names = { home: 'Home', schedule: 'Schedule', courtside: 'Courtside', standings: 'Standings', teams: 'Teams', players: 'Players', setup: 'Setup', leagues: 'Leagues', 'new-league': 'New league' };
    document.title = `${names[S.route.name] || 'Home'} · ${league().name} · DinkLeague`;
    app.innerHTML = renderShell((views[S.route.name] || renderHome)());
  }

  // ── Scoring console logic ──────────────────────────────────────────────────

  function normalizeGamesForConsole(match, baseGames) {
    const n = league().gamesPerMatch;
    const existing = Array.isArray(baseGames) ? baseGames : [];
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const src = existing[i];
      out.push({
        homePlayers: src && Array.isArray(src.homePlayers) ? [...src.homePlayers] : [],
        awayPlayers: src && Array.isArray(src.awayPlayers) ? [...src.awayPlayers] : [],
        homeScore: src && Number.isInteger(src.homeScore) ? src.homeScore : 0,
        awayScore: src && Number.isInteger(src.awayScore) ? src.awayScore : 0,
      });
    }
    return out;
  }

  function allLineupsFull(games, ppg) {
    return Array.isArray(games) && games.length > 0 && games.every((g) => (g.homePlayers || []).length >= ppg && (g.awayPlayers || []).length >= ppg);
  }

  // Suggest lineups so teammates partner with every other teammate before repeating,
  // with balanced appearances; pairings across the two teams are randomized.
  function suggestLineups(match, games, { fresh = false } = {}) {
    const ppg = league().playersPerGame;
    const week = weekByNumber(match.weekNumber);
    const poolFor = (team) => {
      const eff = effectiveRosterIds(team, week).filter((id) => IDX.players.get(id)?.active !== false);
      const avail = eff.filter((id) => week?.availability?.[id] !== false);
      return avail.length >= ppg ? avail : eff;
    };
    const homeExisting = games.map((g) => (fresh ? [] : (g.homePlayers || []).slice()));
    const awayExisting = games.map((g) => (fresh ? [] : (g.awayPlayers || []).slice()));
    const plans = window.DinkLineups.planMatchLineups({
      homePool: poolFor(teamById(match.homeTeamId)),
      awayPool: poolFor(teamById(match.awayTeamId)),
      homeExisting,
      awayExisting,
      gameCount: games.length,
      playersPerGame: ppg,
    });
    games.forEach((g, i) => {
      g.homePlayers = plans.home[i] || g.homePlayers;
      g.awayPlayers = plans.away[i] || g.awayPlayers;
    });
    return games;
  }

  function openScoring(matchId, { force = false } = {}) {
    const match = IDX.matches.get(matchId);
    if (!match) { S.scoring = null; return; }
    if (!force && S.scoring && S.scoring.matchId === matchId) return;
    if (match.status === 'final') {
      S.scoring = { matchId, games: normalizeGamesForConsole(match, match.games), activeGame: 0, restored: false, restoredAt: null, error: '', notice: '', saving: false };
      return;
    }
    let games = normalizeGamesForConsole(match, match.games);
    let activeGame = 0; let restored = false; let restoredAt = null;
    const draft = canManage() ? readDraft(matchId) : null;
    if (draft && Array.isArray(draft.games) && Number(draft.baseUpdatedAt || 0) === Number(match.updatedAt || 0)) {
      if (draft.games.length >= 1 && draft.games.length <= league().gamesPerMatch) {
        games = normalizeGamesForConsole(match, draft.games);
        activeGame = clamp(Number(draft.activeGame) || 0, 0, league().gamesPerMatch - 1);
        restored = true; restoredAt = draft.savedAt || Date.now();
      } else removeDraft(matchId);
    } else if (draft) removeDraft(matchId);
    games = suggestLineups(match, games);
    S.scoring = { matchId, games, activeGame, restored, restoredAt, error: '', notice: '', saving: false, backupSavedAt: restored ? restoredAt : null };
  }

  function readDraft(matchId) { return lsGet(draftKey(matchId)); }
  function removeDraft(matchId) { lsSet(draftKey(matchId), null); }
  function autosaveLocal() {
    const sc = S.scoring; if (!sc || sc.saving || !canManage()) return;
    const match = IDX.matches.get(sc.matchId); if (!match || match.status === 'final') return;
    const now = Date.now();
    lsSet(draftKey(sc.matchId), { savedAt: now, baseUpdatedAt: match.updatedAt || 0, games: sc.games, activeGame: sc.activeGame });
    sc.backupSavedAt = now;
  }

  function rerenderScoring() {
    const app = $('#app'); if (!app) return;
    const y = window.scrollY;
    app.innerHTML = renderScoring();
    window.scrollTo(0, y);
  }

  function setActiveGame(index) {
    const sc = S.scoring; if (!sc || sc.saving) return;
    const next = clamp(Number(index) || 0, 0, sc.games.length - 1);
    if (next === sc.activeGame) return;
    sc.activeGame = next; sc.error = '';
    autosaveLocal();
    rerenderScoring();
  }

  function adjustScore(side, delta) {
    const sc = S.scoring; if (!sc || !canManage() || sc.saving) return;
    const match = IDX.matches.get(sc.matchId); if (!match || match.status === 'final') return;
    const g = sc.games[sc.activeGame]; if (!g) return;
    const key = side === 'home' ? 'homeScore' : 'awayScore';
    const next = clamp((Number(g[key]) || 0) + Number(delta || 0), 0, 99);
    if (next === g[key]) return;
    g[key] = next; sc.error = ''; sc.notice = '';
    autosaveLocal();
    rerenderScoring();
  }

  function toggleLineup(side, playerId) {
    const sc = S.scoring; if (!sc || !canManage() || sc.saving) return;
    const match = IDX.matches.get(sc.matchId); if (!match || match.status === 'final') return;
    const g = sc.games[sc.activeGame]; if (!g) return;
    const key = side === 'home' ? 'homePlayers' : 'awayPlayers';
    const arr = g[key]; const ppg = league().playersPerGame;
    const idx = arr.indexOf(playerId);
    if (idx >= 0) arr.splice(idx, 1);
    else if (arr.length >= ppg) {
      if (ppg === 1) { arr.splice(0, arr.length, playerId); }
      else { toast('This game\u2019s lineup already has two players. Tap a picked player to remove them first.', 'info'); return; }
    } else arr.push(playerId);
    sc.error = ''; sc.notice = '';
    autosaveLocal();
    rerenderScoring();
  }

  function suggestActiveLineups() {
    const sc = S.scoring; if (!sc || !canManage() || sc.saving) return;
    const match = IDX.matches.get(sc.matchId); if (!match || match.status === 'final') return;
    const l = league();
    const full = allLineupsFull(sc.games, l.playersPerGame);
    sc.games = suggestLineups(match, sc.games, { fresh: full });
    sc.error = ''; sc.notice = '';
    autosaveLocal();
    const message = full
      ? 'Shuffled all lineups into new pairings.'
      : l.gameType === 'singles'
        ? 'Auto-filled open lineup spots in fair rotation.'
        : 'Auto-filled open lineup spots with fresh partner pairings.';
    toast(message, 'info');
    rerenderScoring();
  }

  function discardLocalDraft() {
    const sc = S.scoring; if (!sc) return;
    const id = sc.matchId;
    removeDraft(id);
    S.scoring = null;
    openScoring(id, { force: true });
    toast('Local draft discarded. Showing the last version saved to the league.', 'info');
    rerenderScoring();
  }

  function clientFinalProblem(games) {
    const l = league(); const ppg = l.playersPerGame;
    if (!Array.isArray(games) || games.length !== l.gamesPerMatch) {
      return `Record all ${l.gamesPerMatch} game${l.gamesPerMatch === 1 ? '' : 's'} before finalizing.`;
    }
    for (let i = 0; i < games.length; i += 1) {
      const g = games[i]; const no = i + 1;
      const sideProblem = (arr, label) => {
        if (arr.length !== ppg) return `Game ${no}: ${label} lineup needs exactly ${ppg} player${ppg > 1 ? 's' : ''}.`;
        if (new Set(arr).size !== arr.length) return `Game ${no}: a ${label.toLowerCase()} player is listed twice.`;
        return null;
      };
      const lineupErr = sideProblem(g.homePlayers, 'Home') || sideProblem(g.awayPlayers, 'Away');
      if (lineupErr) return lineupErr;
      if (!Number.isInteger(g.homeScore) || !Number.isInteger(g.awayScore) || g.homeScore < 0 || g.awayScore < 0) return `Game ${no}: scores must be whole numbers of 0 or more.`;
      if (g.homeScore === g.awayScore) return `Game ${no}: a game cannot end in a tie.`;
      const w = Math.max(g.homeScore, g.awayScore); const margin = Math.abs(g.homeScore - g.awayScore);
      if (w < l.pointsToWin) return `Game ${no}: winner needs at least ${l.pointsToWin} points.`;
      if (margin < l.winBy) return `Game ${no}: winner must win by at least ${l.winBy}.`;
    }
    return null;
  }

  async function submitScoring(status) {
    const sc = S.scoring; if (!sc || sc.saving) return;
    const match = IDX.matches.get(sc.matchId); if (!match) return;
    if (!requireAdmin('Unlock organizer mode to score and save matches.')) return;
    if (match.status === 'final') return;
    if (status === 'final') {
      const problem = clientFinalProblem(sc.games);
      if (problem) {
        sc.error = problem; sc.notice = '';
        toast(problem, 'error');
        rerenderScoring();
        return;
      }
    }
    sc.saving = true; sc.error = ''; sc.notice = '';
    rerenderScoring();
    try {
      const res = await mutate(`/matches/${match.id}`, { method: 'PUT', body: { status, games: sc.games } });
      removeDraft(match.id);
      const fresh = IDX.matches.get(match.id);
      if (status === 'final') {
        S.scoring = null;
        S.scoreBanner = { matchId: match.id, text: res.message || 'Match finalized. Standings updated.' };
        toast(res.message || 'Match finalized.');
        render();
        window.scrollTo(0, 0);
      } else {
        const live = S.scoring;
        if (live && live.matchId === match.id) {
          live.saving = false; live.restored = false; live.restoredAt = null;
          live.notice = res.message || 'Draft saved to the league.';
          live.backupSavedAt = null; live.error = '';
          if (fresh) live.games = normalizeGamesForConsole(fresh, fresh.games);
        }
        toast(res.message || 'Draft saved.');
        rerenderScoring();
      }
    } catch (err) {
      const live = S.scoring;
      if (live && live.matchId === match.id) {
        live.saving = false; live.error = err.message || 'Could not save the match.'; live.notice = '';
      }
      toast(live?.error || err.message || 'Could not save the match.', 'error');
      rerenderScoring();
    }
  }

  async function finalizeWithConfirm() {
    const sc = S.scoring; if (!sc || sc.saving) return;
    const match = IDX.matches.get(sc.matchId); if (!match) return;
    if (!requireAdmin('Unlock organizer mode to finalize the match.')) return;
    const problem = clientFinalProblem(sc.games);
    if (problem) {
      sc.error = problem; sc.notice = '';
      toast(problem, 'error');
      rerenderScoring();
      return;
    }
    const sum = summaryOf({ games: sc.games });
    const homeTeam = teamById(match.homeTeamId); const awayTeam = teamById(match.awayTeamId);
    const verdict = sum.winner === 'draw'
      ? `The match is level ${sum.home}–${sum.away} on games and counts as a draw.`
      : `${sum.winner === 'home' ? homeTeam.name : awayTeam.name} wins ${Math.max(sum.home, sum.away)}–${Math.min(sum.home, sum.away)} on games.`;
    const ok = await confirmDialog({
      eyebrow: `Week ${match.weekNumber} · Round ${matchRoundNumber(match)} · ${match.court} · ${fmtTime(match.time)}`,
      title: 'Finalize this match?',
      message: `${verdict} Team and player standings update immediately. If a correction is needed later, an organizer can reopen the match.`,
      confirmLabel: 'Finalize match',
    });
    if (ok) await submitScoring('final');
  }

  async function reopenCurrentMatch() {
    const sc = S.scoring; const id = sc?.matchId || S.route.id;
    const match = IDX.matches.get(id);
    if (!match) return;
    if (!requireAdmin('Unlock organizer mode to reopen a final match.')) return;
    const homeTeam = teamById(match.homeTeamId); const awayTeam = teamById(match.awayTeamId);
    const ok = await confirmDialog({
      eyebrow: `Week ${match.weekNumber} · ${homeTeam.name} vs ${awayTeam.name}`,
      title: 'Reopen this final match?',
      message: 'The final result is removed from team and player standings right away, and the scoreboard restarts with empty games. Enter the corrected scores and finalize again.',
      confirmLabel: 'Reopen & edit scores', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/matches/${match.id}/reopen`, { method: 'POST', body: {} });
      removeDraft(match.id);
      S.scoreBanner = null; S.scoring = null;
      openScoring(match.id, { force: true });
      toast(res.message || 'Match reopened.');
      rerenderScoring();
      window.scrollTo(0, 0);
    } catch (err) { toast(err.message, 'error'); }
  }

  // ── Scoring console rendering ──────────────────────────────────────────────

  function scoreTopbar(match, homeTeam, awayTeam) {
    const date = match.date || weekByNumber(match.weekNumber)?.date || '';
    return `<header class="score-topbar">
      <a class="score-back" href="#/schedule?week=${match.weekNumber}" aria-label="Back to Week ${match.weekNumber} schedule">${icon('arrow-left', 20)}</a>
      <div class="score-title">
        <p class="eyebrow">Week ${match.weekNumber} · Round ${matchRoundNumber(match)} · ${esc(fmtDate(date, { weekday: true }))} · ${esc(fmtTime(match.time))} · ${esc(match.court)}</p>
        <h1>${esc(homeTeam.name)} <span class="score-vs">vs</span> ${esc(awayTeam.name)}</h1>
      </div>
      <div class="score-top-actions">${statusPill(match.status)}${adminChip()}</div>
    </header>`;
  }

  function scoreSide(team, side, score, canEdit, gamesWon) {
    const sideLabel = side === 'home' ? 'Home' : 'Away';
    return `<section class="score-side ${gamesWon > 0 ? 'has-wins' : ''}" style="--tc:${esc(team.color)}" aria-label="${esc(team.name)} score">
      <div class="score-side-head">${teamChip(team)}<span class="score-side-role">${sideLabel}</span></div>
      <div class="score-side-controls">
        <button type="button" class="score-step score-minus" data-action="score-delta" data-side="${side}" data-delta="-1" ${canEdit ? '' : 'disabled'} aria-label="Subtract one point from ${esc(team.name)}">${icon('minus', 22)}</button>
        <div class="score-value" aria-live="polite" aria-atomic="true">${Number(score) || 0}</div>
        <button type="button" class="score-step score-plus" data-action="score-delta" data-side="${side}" data-delta="1" ${canEdit ? '' : 'disabled'} aria-label="Add one point to ${esc(team.name)}">${icon('plus', 26)}</button>
      </div>
      <div class="score-side-foot">
        <span>${gamesWon > 0 ? `${plural(gamesWon, 'game')} won` : 'No games won yet'}</span>
        ${gamesWon > 0 ? `<span class="win-dots" aria-hidden="true">${Array.from({ length: gamesWon }).map(() => '<span></span>').join('')}</span>` : ''}
      </div>
    </section>`;
  }

  function gameHintHtml(g, homeTeam, awayTeam, idx) {
    const l = league(); const h = Number(g.homeScore) || 0; const a = Number(g.awayScore) || 0;
    if (h === a && h === 0) return { iconName: 'target', text: `First to ${l.pointsToWin}, win by ${l.winBy}. Tap +1 on either side to begin Game ${idx + 1}.`, tone: '' };
    if (h === a) return { iconName: 'info', text: `Tied ${h}–${a}. ${l.winBy > 1 ? `A side must lead by ${l.winBy} to win.` : 'The next point wins the game.'}`, tone: '' };
    const side = h > a ? 'home' : 'away'; const team = side === 'home' ? homeTeam : awayTeam;
    const w = Math.max(h, a); const lo = Math.min(h, a); const margin = w - lo;
    if (w >= l.pointsToWin && margin >= l.winBy) return { iconName: 'check', text: `${team.name} wins Game ${idx + 1}, ${w}–${lo}.`, tone: 'is-valid' };
    if (w >= l.pointsToWin) return { iconName: 'alert', text: `${team.name} leads ${w}–${lo} but must win by ${l.winBy}.`, tone: 'is-warn' };
    return { iconName: 'target', text: `${team.name} leads ${w}–${lo}. First to ${l.pointsToWin}, win by ${l.winBy}.`, tone: '' };
  }

  function lineupColumn(team, side, game, week, canEdit) {
    const l = league(); const ppg = l.playersPerGame;
    const key = side === 'home' ? 'homePlayers' : 'awayPlayers';
    const chosen = game[key];
    const eff = effectiveRosterIds(team, week);
    const effSet = new Set(eff);
    const availSet = new Set(availableForTeam(team, week));
    const subIns = new Set((week?.subs || []).filter((s) => s.teamId === team.id).map((s) => s.inPlayerId));
    const poolIds = eff.slice();
    for (const id of chosen) if (!effSet.has(id)) poolIds.push(id);
    const slots = [];
    for (let i = 0; i < ppg; i += 1) {
      const id = chosen[i];
      if (!id) {
        slots.push(`<span class="lineup-slot is-empty">${icon('user', 15)}<span>Empty slot</span></span>`);
        continue;
      }
      const p = playerById(id); const valid = effSet.has(id);
      slots.push(`<span class="lineup-slot ${valid ? '' : 'is-invalid'}">${avatar(p.name, team.color, 'avatar-sm')}<span class="lineup-slot-name">${esc(p.name)}</span>${subIns.has(id) ? '<span class="tag tag-sub">SUB</span>' : ''}${!valid ? '<span class="tag tag-warn">Not on roster</span>' : ''}${canEdit ? `<button type="button" class="slot-x" data-action="lineup-toggle" data-side="${side}" data-player="${esc(id)}" aria-label="Remove ${esc(p.name)} from this game">${icon('x', 13)}</button>` : ''}</span>`);
    }
    for (const id of chosen.slice(ppg)) {
      const p = playerById(id); const valid = effSet.has(id);
      slots.push(`<span class="lineup-slot ${valid ? '' : 'is-invalid'}">${avatar(p.name, team.color, 'avatar-sm')}<span class="lineup-slot-name">${esc(p.name)}</span>${!valid ? '<span class="tag tag-warn">Not on roster</span>' : ''}${canEdit ? `<button type="button" class="slot-x" data-action="lineup-toggle" data-side="${side}" data-player="${esc(id)}" aria-label="Remove ${esc(p.name)} from this game">${icon('x', 13)}</button>` : ''}</span>`);
    }
    const chips = poolIds.map((id) => {
      const p = IDX.players.get(id);
      if (!p) return '';
      const picked = chosen.includes(id);
      const isAvail = p.active !== false && availSet.has(id);
      return `<button type="button" class="pick-chip ${picked ? 'is-picked' : ''} ${!isAvail ? 'is-out' : ''} ${subIns.has(id) ? 'is-sub' : ''}" data-action="lineup-toggle" data-side="${side}" data-player="${esc(id)}" aria-pressed="${picked}" ${canEdit ? '' : 'disabled'} title="${picked ? 'Tap to remove from this game' : isAvail ? 'Tap to add to this game' : 'Marked unavailable for this week'}">
        <span class="pick-dot" aria-hidden="true"></span>
        <span class="pick-name">${esc(p.name)}</span>
        ${subIns.has(id) ? '<span class="pick-mark">SUB</span>' : ''}
        ${!isAvail ? '<span class="pick-out">out</span>' : ''}
        ${picked ? icon('check', 13) : ''}
      </button>`;
    }).join('');
    return `<div class="lineup-col" style="--tc:${esc(team.color)}">
      <div class="lineup-col-head">${teamChip(team)}<span class="lineup-count ${chosen.length >= ppg ? 'is-full' : ''}">${chosen.length}/${ppg} picked</span></div>
      <div class="lineup-slots">${slots.join('')}</div>
      <div class="lineup-pool">${chips || '<p class="muted small">No rostered players available for this team.</p>'}</div>
      <p class="lineup-help">${l.gameType === 'singles' ? 'Tap another player to swap them in.' : (chosen.length >= ppg ? 'Tap a picked player to remove them before choosing someone else.' : 'Tap available players to fill this game\u2019s lineup.')}</p>
    </div>`;
  }

  function renderScoring() {
    const match = IDX.matches.get(S.route.id);
    if (!match) {
      return `<div class="score-shell"><div class="score-missing">${emptyState('search', 'Match not found', 'This match may have been removed from the schedule, or a fresh auto-schedule run replaced it.', '<a class="btn btn-primary" href="#/schedule">Back to schedule</a>')}</div></div>`;
    }
    if (!S.scoring || S.scoring.matchId !== match.id) openScoring(match.id);
    const sc = S.scoring;
    if (match.status === 'final') return renderScoreFinal(match);
    const l = league();
    const homeTeam = teamById(match.homeTeamId); const awayTeam = teamById(match.awayTeamId);
    const week = weekByNumber(match.weekNumber);
    const activeIdx = clamp(sc.activeGame, 0, sc.games.length - 1);
    const g = sc.games[activeIdx];
    const validCount = sc.games.filter(isGameValid).length;
    const doneSum = summaryOf({ games: sc.games.filter(isGameValid) });
    const canEdit = canManage() && !sc.saving;
    const lineupsFull = allLineupsFull(sc.games, l.playersPerGame);
    const hint = gameHintHtml(g, homeTeam, awayTeam, activeIdx);
    const restoreBanner = sc.restored
      ? `<div class="inline-note note-info score-banner">${icon('clock', 16)}<span><strong>Restored an unsaved draft</strong> from this device (${esc(relTime(sc.restoredAt))}). It has not been sent to the league yet — save or finalize when ready.</span><button type="button" class="btn btn-sm btn-ghost" data-action="discard-local-draft">Discard draft</button></div>`
      : '';
    const readonlyBanner = !canManage()
      ? (isArchived()
        ? `<div class="inline-note note-warn score-banner">${icon('archive', 16)}<span>This season is archived and read-only. Reopen the season to edit scores.</span></div>`
        : `<div class="inline-note note-warn score-banner">${icon('lock', 16)}<span>You\u2019re viewing the scoring console in read-only mode. Unlock organizer mode to keep score.</span><button type="button" class="btn btn-sm btn-primary" data-action="open-auth">Unlock</button></div>`)
      : '';
    const tabs = sc.games.map((gg, i) => {
      const valid = isGameValid(gg);
      const started = valid || gg.homeScore || gg.awayScore;
      return `<button type="button" role="tab" aria-selected="${i === activeIdx}" class="game-tab ${i === activeIdx ? 'is-active' : ''} ${valid ? 'is-complete' : ''}" data-action="game-tab" data-index="${i}">
        <span class="game-tab-label">Game ${i + 1}</span>
        <span class="game-tab-score">${started ? `${gg.homeScore}–${gg.awayScore}` : 'Not started'}</span>
        <span class="game-tab-mark" aria-hidden="true">${valid ? icon('check', 13) : ''}</span>
      </button>`;
    }).join('');
    const pairNames = (ids) => {
      const names = (ids || []).map((id) => playerById(id)?.name).filter(Boolean).slice(0, l.playersPerGame);
      if (!names.length) return ['TBD'];
      while (names.length < l.playersPerGame) names.push('TBD');
      return names.map(esc);
    };
    const summarySide = (ids, side) => `<span class="ms-side ms-${side}">${pairNames(ids).map((name) => `<span>${name}</span>`).join('')}</span>`;
    const summaryRows = sc.games.map((gg, i) => {
      const valid = isGameValid(gg); const hw = gg.homeScore > gg.awayScore;
      const state = valid ? `${hw ? homeTeam.name : awayTeam.name} won` : (gg.homeScore === 0 && gg.awayScore === 0 ? 'Not scored' : 'In progress');
      return `<button type="button" class="match-summary-row ${i === activeIdx ? 'is-active' : ''}" data-action="game-tab" data-index="${i}">
        <span class="ms-meta"><span class="ms-game">Game ${i + 1}</span><span class="ms-state ${valid ? 'is-valid' : ''}">${esc(state)}</span></span>
        <span class="ms-matchup">${summarySide(gg.homePlayers, 'home')}<span class="ms-score">${gg.homeScore}–${gg.awayScore}</span>${summarySide(gg.awayPlayers, 'away')}</span>
      </button>`;
    }).join('');
    const footStatus = sc.saving
      ? `<span class="muted">${icon('refresh', 15)} Saving…</span>`
      : sc.error
        ? `<span class="text-danger">${icon('alert', 15)} Not saved — fix the issue above</span>`
        : sc.backupSavedAt
          ? `<span class="muted">${icon('check', 15)} ${sc.notice ? esc(sc.notice) : 'Local backup on this device'}</span>`
          : `<span class="muted">${icon('shield', 15)} ${canManage() ? 'Changes stay on this device until you save' : isArchived() ? 'Archived season · read-only' : 'Read-only preview'}</span>`;
    const footer = canManage()
      ? `<button type="button" class="btn btn-ghost" data-action="save-draft" ${sc.saving ? 'disabled' : ''}>${icon('cloud', 16)} Save draft</button>
         <button type="button" class="btn btn-lime" data-action="finalize-match" ${sc.saving ? 'disabled' : ''}>${icon('check', 17)} ${sc.saving ? 'Saving…' : 'Finalize match'}</button>`
      : isArchived()
        ? `<span class="muted small">${icon('archive', 16)} Season archived</span>`
        : `<button type="button" class="btn btn-primary" data-action="open-auth">${icon('unlock', 16)} Unlock to score</button>`;

    return `<div class="score-shell">
      ${scoreTopbar(match, homeTeam, awayTeam)}
      <div class="score-scroll">
        <div class="score-wrap">
          ${restoreBanner}${readonlyBanner}
          <div class="score-progress-row">
            <div class="score-progress-text"><strong>Game ${activeIdx + 1} of ${sc.games.length}</strong><span class="muted">${validCount} of ${sc.games.length} game${sc.games.length === 1 ? '' : 's'} complete${validCount ? ` · ${doneSum.home}–${doneSum.away} on games` : ''}</span></div>
            <div class="score-progress-bar" aria-hidden="true"><span style="width:${Math.round((validCount / sc.games.length) * 100)}%"></span></div>
          </div>
          <div class="game-tabs" role="tablist" aria-label="Games in this match">${tabs}</div>
          <div class="scoreboard">
            ${scoreSide(homeTeam, 'home', g.homeScore, canEdit, doneSum.home)}
            ${scoreSide(awayTeam, 'away', g.awayScore, canEdit, doneSum.away)}
          </div>
          <div class="game-result-line ${hint.tone}" role="status">${icon(hint.iconName, 16)}<span>${esc(hint.text)}</span></div>
          <section class="panel lineups-panel">
            <div class="section-head">
              <div><h2>Game ${activeIdx + 1} lineups</h2><p>${l.gameType === 'singles' ? 'Pick 1 player per side for this game. Suggested lineups rotate fairly through the available players.' : 'Pick 2 players per side for this game. Suggested lineups rotate partners so every teammate pairs up before repeating, and cross-team matchups are shuffled.'}</p></div>
              ${canManage() ? `<button type="button" class="btn btn-sm btn-ghost" data-action="suggest-lineups" ${sc.saving ? 'disabled' : ''}>${icon('sparkles', 15)} ${lineupsFull ? 'Shuffle lineups' : 'Auto-fill empty spots'}</button>` : ''}
            </div>
            <div class="lineups-grid">
              ${lineupColumn(homeTeam, 'home', g, week, canEdit)}
              ${lineupColumn(awayTeam, 'away', g, week, canEdit)}
            </div>
          </section>
          <section class="panel match-summary-card">
            <div class="section-head"><div><h2>Match so far</h2><p>Tap a game to jump to it.</p></div></div>
            <div class="match-summary-list">${summaryRows}</div>
          </section>
          ${sc.error ? `<div class="form-error show score-error" role="alert">${icon('alert', 16)}<span>${esc(sc.error)}</span></div>` : ''}
        </div>
      </div>
      <footer class="score-foot">
        <div class="score-foot-inner">
          <div class="score-foot-status">${footStatus}</div>
          <div class="score-foot-actions">${footer}</div>
        </div>
      </footer>
    </div>`;
  }

  function renderScoreFinal(match) {
    const h = league();
    const homeTeam = teamById(match.homeTeamId); const awayTeam = teamById(match.awayTeamId);
    const sum = summaryOf(match);
    const winnerTeam = sum.winner === 'home' ? homeTeam : sum.winner === 'away' ? awayTeam : null;
    const date = match.date || weekByNumber(match.weekNumber)?.date || '';
    const banner = S.scoreBanner && S.scoreBanner.matchId === match.id
      ? `<div class="inline-note note-ok score-banner">${icon('check', 16)}<span>${esc(S.scoreBanner.text)}</span></div>` : '';
    const readonly = !canManage()
      ? (isArchived()
        ? `<div class="inline-note note-warn score-banner">${icon('archive', 16)}<span>This season is archived. Reopen the season to edit scores or finalize matches again.</span></div>`
        : `<div class="inline-note note-warn score-banner">${icon('lock', 16)}<span>Final results are public to view. Only an organizer with the PIN can reopen a match to correct a score.</span></div>`)
      : '';
    const gameCards = (match.games || []).map((g, i) => {
      const hw = g.homeScore > g.awayScore; const valid = isGameValid(g);
      const row = (team, players, score, won) => `<div class="final-game-row ${won ? 'is-winner' : ''}">
        <span class="final-game-score">${score}</span>
        <div class="final-game-players"><strong>${esc(team.name)}</strong><small>${esc((players || []).map((id) => playerById(id).name).join(' & ') || 'No lineup recorded')}</small></div>
      </div>`;
      return `<article class="final-game-card panel">
        <header class="final-game-head"><span class="eyebrow">Game ${i + 1}</span><span class="tag ${valid ? 'tag-ok' : 'tag-warn'}">${valid ? `${hw ? esc(homeTeam.name) : esc(awayTeam.name)} won` : 'Check score'}</span></header>
        ${row(homeTeam, g.homePlayers, g.homeScore, hw)}
        ${row(awayTeam, g.awayPlayers, g.awayScore, !hw)}
      </article>`;
    }).join('');
    return `<div class="score-shell">
      ${scoreTopbar(match, homeTeam, awayTeam)}
      <div class="score-scroll">
        <div class="score-wrap score-wrap-final">
          ${banner}${readonly}
          <section class="final-hero panel">
            <p class="eyebrow">Final result · Week ${match.weekNumber} · ${esc(fmtDateLong(date))}</p>
            <div class="final-scoreline">
              <div class="final-team ${sum.winner === 'home' ? 'is-winner' : ''}" style="--tc:${esc(homeTeam.color)}">${avatar(homeTeam.name, homeTeam.color, 'avatar-lg')}<div><small>Home</small><h2>${esc(homeTeam.name)}</h2></div></div>
              <div class="final-games"><span class="final-num">${sum.home}</span><span class="final-dash">–</span><span class="final-num">${sum.away}</span><small>games</small></div>
              <div class="final-team is-away ${sum.winner === 'away' ? 'is-winner' : ''}" style="--tc:${esc(awayTeam.color)}">${avatar(awayTeam.name, awayTeam.color, 'avatar-lg')}<div><small>Away</small><h2>${esc(awayTeam.name)}</h2></div></div>
            </div>
            <p class="final-verdict">${sum.winner === 'draw' ? `${icon('info', 16)} Match drawn — level on games` : `${icon('trophy', 16)} ${esc(winnerTeam.name)} wins the match`}</p>
            <div class="final-meta">
              <span>${icon('map-pin', 14)} ${esc(match.court)}</span>
              <span>${icon('clock', 14)} ${esc(fmtTime(match.time))}</span>
              <span>${icon('check', 14)} Finalized ${esc(relTime(match.finalizedAt))}</span>
              <span>${icon('list', 14)} ${plural(match.games.length, 'game')} · ${h.pointsToWin} pts, win by ${h.winBy}</span>
            </div>
          </section>
          <div class="final-games-grid">${gameCards}</div>
          <div class="final-actions">
            <a class="btn btn-primary" href="#/courtside">${icon('arrow-left', 16)} Back to courtside</a>
            <a class="btn btn-outline" href="#/schedule?week=${match.weekNumber}">${icon('calendar', 16)} Week ${match.weekNumber} schedule</a>
            ${canManage()
              ? `<button type="button" class="btn btn-danger-outline" data-action="reopen-match">${icon('rotate', 16)} Reopen &amp; edit score</button>`
              : S.admin
                ? ''
                : `<button type="button" class="btn btn-ghost" data-action="open-auth">${icon('unlock', 16)} Organizer sign in</button>`}
          </div>
        </div>
      </div>
    </div>`;
  }

  // ── Home dashboard ─────────────────────────────────────────────────────────

  function renderMiniStandings() {
    const rows = (S.data.standings?.teams || []).slice(0, 5);
    if (!rows.length) return `<p class="muted small empty-inline">No teams yet. <a class="link-inline" href="#/teams">Create the first team</a>.</p>`;
    return `<ol class="mini-stand">${rows.map((r) => `<li>
      <span class="mini-rank">${r.rank}</span>${teamDot({ color: r.color }, 10)}
      <span class="mini-team">${esc(r.name)}</span>
      <span class="mini-gp">${r.played} GP</span>
      <strong class="mini-pts">${r.points} pts</strong>
    </li>`).join('')}</ol>`;
  }

  function renderActivity() {
    const items = (S.data.activity || []).slice(0, 6);
    if (!items.length) return `<p class="muted small empty-inline">${icon('list', 15)} League updates will appear here as the season takes shape.</p>`;
    return `<ul class="activity-list">${items.map((a) => `<li class="activity-item">
      <span class="activity-icon">${icon(ACTIVITY_ICONS[a.type] || 'dot', 15)}</span>
      <div class="activity-copy"><span>${esc(a.text)}</span><small>${esc(relTime(a.ts))}</small></div>
    </li>`).join('')}</ul>`;
  }

  function renderChecklist(steps) {
    return `<section class="panel checklist-panel">
      <div class="section-head"><div><h2>${icon('sparkles', 18)} Get league night ready</h2><p>A few quick steps before the first serve.</p></div></div>
      <ol class="checklist">${steps.map((s, i) => `<li class="check-item ${s.done ? 'is-done' : ''}">
        <span class="check-mark">${s.done ? icon('check', 14) : i + 1}</span>
        <div class="check-copy"><strong>${esc(s.label)}</strong><small>${esc(s.hint)}</small></div>
        <a class="btn btn-sm ${s.done ? 'btn-ghost' : 'btn-primary'}" href="${s.href}">${esc(s.cta)}</a>
      </li>`).join('')}</ol>
    </section>`;
  }

  function renderHome() {
    const l = league(); const d = S.data;
    const archived = l.status === 'archived';
    const champion = archived ? l.champion : null;
    const players = d.players || []; const allTeams = d.teams || []; const teams = activeTeams();
    const matches = d.matches || [];
    const finals = matches.filter((m) => m.status === 'final');
    const rostered = rosteredPlayerIds();
    const freeAgents = players.filter((p) => p.active !== false && !rostered.has(p.id));
    const rosterReady = teams.filter((t) => (t.roster || []).length >= l.minRosterSize).length;
    const nextWeek = pickNextWeek();
    const weekMatches = nextWeek ? matchesForWeek(nextWeek.weekNumber) : [];
    const weekFinals = weekMatches.filter((m) => m.status === 'final').length;
    const toScore = weekMatches.length - weekFinals;
    const standingsLeader = (d.standings.teams || []).find((t) => t.played > 0) || null;
    const leader = champion || standingsLeader;
    const canAuto = rosterReady >= 2;
    const steps = [
      { done: players.length > 0, label: 'Add players to the pool', hint: players.length ? plural(players.length, 'player') + ' in the directory' : 'No players yet', href: '#/players', cta: players.length ? 'Players' : 'Add players' },
      { done: teams.length >= 2 && rosterReady >= 2, label: `Build two teams with ${l.minRosterSize}+ rostered players`, hint: teams.length ? `${plural(teams.length, 'active team')} · ${rosterReady} roster-ready` : 'No teams yet', href: '#/teams', cta: teams.length ? 'Teams' : 'Create teams' },
      { done: matches.length > 0, label: 'Auto-schedule a league night', hint: matches.length ? `${plural(matches.length, 'match', 'matches')} on the calendar` : 'Nothing scheduled yet', href: '#/schedule', cta: 'Schedule' },
      { done: finals.length > 0, label: 'Score a match courtside', hint: finals.length ? `${plural(finals.length, 'final result')} recorded` : 'No final results yet', href: '#/courtside', cta: 'Courtside' },
    ];
    const showChecklist = !archived && !(players.length && teams.length >= 2 && matches.length > 0);
    const weekEmptyCta = canManage() && canAuto
      ? `<button type="button" class="btn btn-primary" data-action="schedule-auto-week" data-week="${nextWeek.weekNumber}">${icon('sparkles', 16)} Auto-schedule week ${nextWeek.weekNumber}</button>`
      : `<a class="btn btn-outline" href="#/schedule?week=${nextWeek.weekNumber}">${icon('calendar', 16)} Open week ${nextWeek.weekNumber}</a>`;

    const heroCopy = archived
      ? `<p class="eyebrow on-dark">Season complete${l.season ? ` · ${esc(l.season)}` : ''}</p>
        ${champion
          ? `<h2>${esc(champion.name)} <span class="hero-dot">·</span> Season champions</h2>
             <p class="hero-sub">${icon('trophy', 15)} ${plural(champion.points, 'pt')} <span class="sep">·</span> ${champion.wins}W–${champion.losses}L${champion.draws ? `–${champion.draws}D` : ''} <span class="sep">·</span> ${champion.gameWins}–${champion.gameLosses} games</p>`
          : `<h2>Season ended</h2><p class="hero-sub">No final matches were recorded, so no champion was crowned.</p>`}
        <div class="hero-actions">
          <a class="btn btn-lime" href="#/standings">${icon('trophy', 16)} Final standings</a>
          <a class="btn btn-hero-ghost" href="#/leagues">${icon('folders', 16)} All leagues</a>
        </div>`
      : `<p class="eyebrow on-dark">Next league night</p>
        <h2>Week ${nextWeek.weekNumber} <span class="hero-dot">·</span> ${esc(fmtDateLong(nextWeek.date))}</h2>
        <p class="hero-sub">${l.venue ? `${icon('map-pin', 15)} ${esc(l.venue)} <span class="sep">·</span> ` : ''}${icon('clock', 15)} ${l.timeSlots.map(fmtTime).map(esc).join(', ')} <span class="sep">·</span> ${icon('users', 15)} ${plural(l.courts.length, 'court')}</p>
        <div class="hero-pills">
          <span class="hero-pill">${icon('list', 15)} ${plural(weekMatches.length, 'match', 'matches')}</span>
          <span class="hero-pill">${icon('check', 15)} ${weekFinals} final</span>
          ${toScore > 0 ? `<span class="hero-pill hero-pill-lime">${icon('target', 15)} ${plural(toScore, 'match', 'matches')} to score</span>` : ''}
        </div>
        <div class="hero-actions">
          <a class="btn btn-lime" href="#/schedule?week=${nextWeek.weekNumber}">${icon('calendar', 16)} Week ${nextWeek.weekNumber} schedule</a>
          ${toScore > 0 ? `<a class="btn btn-hero-ghost" href="#/courtside">${icon('target', 16)} Open courtside</a>` : ''}
        </div>`;

    return `${pageHead({
      eyebrow: archived ? `League archive${l.season ? ` · ${esc(l.season)}` : ''}` : `League HQ${l.season ? ` · ${l.season}` : ''}`,
      title: esc(l.name),
      subtitle: esc([l.venue, `${plural(l.weeks, 'week')}`, l.gameType === 'singles' ? 'Singles' : 'Doubles', `${plural(l.gamesPerMatch, 'game')} per team each week`].filter(Boolean).join(' · ')),
      actions: `<a class="btn btn-outline" href="#/schedule">${icon('calendar', 16)} Schedule</a><a class="btn btn-primary" href="#/courtside">${icon('target', 16)} ${archived ? 'Results' : 'Courtside'}</a>`,
    })}
    ${showChecklist ? renderChecklist(steps) : ''}
    <section class="hero-card ${archived ? 'hero-card-champion' : ''}">
      <div class="hero-card-copy">${heroCopy}</div>
      <div class="hero-court" aria-hidden="true">
        <svg viewBox="0 0 300 210" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="22" y="18" width="256" height="174" rx="5" stroke-opacity=".5"/>
          <path d="M22 105h256" stroke-opacity=".5"/>
          <path d="M86 18v174M214 18v174" stroke-opacity=".4"/>
          <path d="M86 105h128" stroke-opacity=".4"/>
          <path d="M150 18v174" stroke-dasharray="4 6" stroke-opacity=".35"/>
          <circle cx="196" cy="70" r="8" fill="#C8F135" stroke="none"/>
          <g fill="#0F3D34" stroke="none"><circle cx="193.2" cy="68.2" r="1.2"/><circle cx="198.8" cy="68.2" r="1.2"/><circle cx="193.2" cy="71.8" r="1.2"/><circle cx="198.8" cy="71.8" r="1.2"/></g>
        </svg>
      </div>
    </section>
    <div class="stat-grid">
      ${statCard('users', 'Active teams', String(teams.length), teams.length ? `${rosterReady} roster-ready` : 'Build your first team', '#/teams')}
      ${statCard('user', 'Players', String(players.length), players.length ? `${freeAgents.length} free agent${freeAgents.length === 1 ? '' : 's'} available to sub` : 'Add players to get started', '#/players')}
      ${statCard('target', 'Final results', `${finals.length}/${matches.length}`, matches.length ? (finals.length === matches.length ? 'Every match is final' : `${matches.length - finals.length} still to score`) : 'No matches scheduled yet', '#/courtside')}
      ${statCard('trophy', archived ? 'League champion' : 'League leader', leader ? leader.name : '—', leader ? `${plural(leader.points, 'pt')} · ${leader.wins}W–${leader.losses}L${leader.draws ? `–${leader.draws}D` : ''}${archived ? ' · season ended' : ''}` : (archived ? 'Season ended without final results' : 'Waiting for the first final'), '#/standings')}
    </div>
    <div class="home-grid">
      <section class="panel home-week">
        <div class="section-head">
          <div><h2>${archived ? `Final week ${nextWeek.weekNumber} matchups` : `Week ${nextWeek.weekNumber} matchups`}</h2><p>${esc(fmtDateLong(nextWeek.date))}${l.venue ? ` · ${esc(l.venue)}` : ''}</p></div>
          <a class="link-btn" href="#/schedule?week=${nextWeek.weekNumber}">Full schedule ${icon('arrow-right', 14)}</a>
        </div>
        ${weekMatches.length ? renderRoundGroups(weekMatches) : emptyState('calendar', `Week ${nextWeek.weekNumber} is open`, 'No matches are on the calendar for this league night yet.', weekEmptyCta)}
      </section>
      <div class="home-side">
        <section class="panel">
          <div class="section-head">
            <div><h2>${archived ? 'Final standings' : 'Team standings'}</h2><p>${d.standings.finalsCount ? `From ${plural(d.standings.finalsCount, 'final match', 'final matches')}` : 'Fills in after the first final'}</p></div>
            <a class="link-btn" href="#/standings">All standings ${icon('arrow-right', 14)}</a>
          </div>
          ${renderMiniStandings()}
        </section>
        <section class="panel">
          <div class="section-head"><div><h2>Recent moves</h2><p>Schedule, roster and result updates</p></div></div>
          ${renderActivity()}
        </section>
      </div>
    </div>`;
  }

  // ── Schedule & weekly roster ───────────────────────────────────────────────

  function renderScheduleSummary(summary) {
    if (!summary) return '';
    const inel = summary.ineligible || []; const sits = summary.sitOuts || [];
    const allGood = !inel.length && !sits.length;
    const l = league();
    const roundsUsed = summary.roundsUsed ?? (summary.matchCount ? Math.ceil(summary.matchCount / Math.max(1, l.courts.length)) : 0);
    const roundsText = summary.matchCount ? ` across ${plural(roundsUsed, 'round')}` : '';
    return `<div class="summary-box">
      <div class="summary-head">
        <span class="summary-icon">${icon('sparkles', 18)}</span>
        <div><strong>Auto-scheduler report</strong><small>Generated ${esc(relTime(summary.generatedAt))} · ${plural(summary.matchCount, 'match', 'matches')} placed${roundsText} · ${summary.openSlots} of ${summary.slots} slot${summary.slots === 1 ? '' : 's'} left open</small></div>
      </div>
      ${allGood
        ? `<p class="summary-ok">${icon('check', 15)} Every active team was eligible and got a match this week.</p>`
        : `<div class="summary-groups">
          ${inel.length ? `<div class="summary-group"><span class="summary-label warn">${icon('alert', 14)} Ineligible — not scheduled</span><div class="summary-chips">${inel.map((x) => `<span class="summary-chip warn"><strong>${esc(teamById(x.teamId).name || x.teamName)}</strong> ${esc(x.reason)}</span>`).join('')}</div></div>` : ''}
          ${sits.length ? `<div class="summary-group"><span class="summary-label">${icon('clock', 14)} Sitting out this week</span><div class="summary-chips">${sits.map((x) => `<span class="summary-chip"><strong>${esc(teamById(x.teamId).name || x.teamName)}</strong> ${esc(x.reason)}</span>`).join('')}</div></div>` : ''}
        </div>`}
    </div>`;
  }

  function renderWeekTeamCard(team, week, hasFinal) {
    const l = league(); const wn = week.weekNumber;
    const subs = (week.subs || []).filter((s) => s.teamId === team.id);
    const eff = effectiveRosterIds(team, week);
    const availSet = new Set(availableForTeam(team, week));
    const subInSet = new Set(subs.map((s) => s.inPlayerId));
    const rosterSize = (team.roster || []).length;
    const availCount = availSet.size;
    const statusTags = [];
    if (team.active === false) statusTags.push('<span class="tag tag-muted">Inactive</span>');
    if (rosterSize < l.minRosterSize) statusTags.push(`<span class="tag tag-warn">${icon('alert', 12)} Roster ${rosterSize}/${l.minRosterSize} — below minimum</span>`);
    else if (availCount < l.minAvailablePerTeam) statusTags.push(`<span class="tag tag-warn">${icon('alert', 12)} Only ${availCount} available — needs ${l.minAvailablePerTeam}</span>`);
    else statusTags.push(`<span class="tag tag-ok">${icon('check', 12)} Ready · ${availCount} available</span>`);
    const chips = eff.map((id) => {
      const p = IDX.players.get(id); if (!p) return '';
      const isSub = subInSet.has(id);
      const inactive = p.active === false;
      const avail = !inactive && availSet.has(id);
      const canToggle = canManage() && !inactive && !S.availBusy;
      const inner = `<span class="avail-dot" aria-hidden="true"></span><span class="avail-name">${esc(p.name)}</span>${inactive ? '<span class="avail-tag">Inactive</span>' : isSub ? '<span class="avail-tag">SUB</span>' : ''}<span class="avail-state" aria-hidden="true">${avail ? icon('check', 13) : icon('x', 13)}</span>`;
      const cls = `avail-chip ${avail ? 'is-available' : 'is-out'} ${isSub ? 'is-sub' : ''} ${inactive ? 'is-inactive' : ''}`;
      const title = inactive ? `${p.name} is inactive` : `${p.name} — ${avail ? 'available (tap to mark out)' : 'unavailable (tap to mark available)'}`;
      return canToggle || (canManage() && inactive)
        ? `<button type="button" class="${cls}" data-action="toggle-availability" data-week="${wn}" data-player="${esc(id)}" aria-pressed="${avail}" title="${esc(title)}" ${canToggle ? '' : 'disabled'}>${inner}</button>`
        : `<span class="${cls}" title="${esc(title)}">${inner}</span>`;
    }).join('');
    const subLines = subs.map((s) => `<div class="sub-line">
      <span class="sub-out">${esc(playerById(s.outPlayerId).name)}</span>${icon('arrow-right', 13)}<span class="sub-in">${esc(playerById(s.inPlayerId).name)}</span>
      <span class="tag tag-sub">Week sub</span>
      ${canManage() && !hasFinal ? `<button type="button" class="slot-x" data-action="delete-sub" data-week="${wn}" data-id="${esc(s.id)}" aria-label="Remove substitute ${esc(playerById(s.inPlayerId).name)}" title="Remove substitute">${icon('x', 13)}</button>` : ''}
    </div>`).join('');
    return `<article class="week-team-card" style="--tc:${esc(team.color)}">
      <header class="week-team-head">
        <div class="week-team-title">${teamDot(team, 11)}<strong>${esc(team.name)}</strong></div>
        <div class="week-team-status">${statusTags.join('')}</div>
      </header>
      <div class="avail-chips">${chips || `<span class="muted small">No players on this roster yet. <a class="link-inline" href="#/teams">Build the roster</a>.</span>`}</div>
      ${subLines ? `<div class="sub-lines">${subLines}</div>` : ''}
      <footer class="week-team-foot">
        <span class="muted small">${plural(rosterSize, 'rostered player')}${subs.length ? ` · ${plural(subs.length, 'sub')}` : ''}</span>
        ${canManage() && !hasFinal && l.maxSubsPerWeek > 0 ? `<button type="button" class="btn btn-sm btn-outline" data-action="open-add-sub" data-week="${wn}" data-team="${esc(team.id)}" ${S.availBusy ? 'disabled' : ''}>${icon('swap', 14)} Add sub</button>` : ''}
      </footer>
    </article>`;
  }

  function renderSchedule() {
    const l = league();
    const weeks = S.data.weeks || [];
    const week = resolveScheduleWeek();
    if (!week) return `${pageHead({ eyebrow: 'Schedule', title: 'Weekly schedule', subtitle: 'Set up league weeks first.' })}${emptyState('calendar', 'No weeks yet', 'League weeks appear here once the season is configured.', '')}`;
    const wn = week.weekNumber; const w = weekByNumber(wn) || week;
    const ms = matchesForWeek(wn);
    const finalCount = ms.filter((m) => m.status === 'final').length;
    const hasFinal = finalCount > 0;
    const totalSlots = l.courts.length * l.timeSlots.length;
    const usedSlots = new Set(ms.map((m) => `${m.time}|${m.court}`)).size;
    const roundsUsed = groupMatchesByRound(ms).length;
    const teams = activeTeams();
    const totalRoster = sum(teams, (t) => (t.roster || []).length);
    const totalAvail = sum(teams, (t) => availableForTeam(t, w).length);
    const rosterReady = teams.filter((t) => (t.roster || []).length >= l.minRosterSize).length;
    const canAuto = rosterReady >= 2;

    const strip = weeks.map((wk) => {
      const c = weekCounts(wk.weekNumber); const st = weekState(wk.weekNumber);
      return `<a class="week-card state-${st.key} ${wk.weekNumber === wn ? 'is-active' : ''}" href="#/schedule?week=${wk.weekNumber}" ${wk.weekNumber === wn ? 'aria-current="true"' : ''}>
        <span class="week-card-top"><span class="week-card-num">Week ${wk.weekNumber}</span>${st.key === 'final' ? `<span class="week-card-ico">${icon('check', 13)}</span>` : st.key === 'live' ? `<span class="week-card-ico is-live">${icon('dot', 12)}</span>` : ''}</span>
        <span class="week-card-date">${esc(fmtDate(wk.date, { weekday: true }))}</span>
        <span class="week-card-foot">${c.total ? `${c.final}/${c.total} final` : 'Open'}</span>
      </a>`;
    }).join('');

    const emptyCta = canManage()
      ? (canAuto
        ? `<button type="button" class="btn btn-primary" data-action="schedule-auto-week" data-week="${wn}">${icon('sparkles', 16)} Auto-schedule week ${wn}</button>`
        : `<a class="btn btn-primary" href="#/teams">${icon('users', 16)} Build roster-ready teams</a>`)
      : isArchived()
        ? ''
        : `<button type="button" class="btn btn-outline" data-action="open-auth">${icon('unlock', 16)} Organizer sign in</button>`;

    return `${pageHead({
      eyebrow: 'Schedule',
      title: 'Weekly schedule',
      subtitle: 'Mark availability, assign weekly substitutes and let the auto-scheduler fill each round across your available courts.',
    })}
    <div class="week-strip" role="tablist" aria-label="League weeks">${strip}</div>
    <section class="panel week-panel">
      <div class="week-panel-head">
        <div>
          <p class="eyebrow">Week ${wn} of ${l.weeks}</p>
          <h2>${esc(fmtDateLong(w.date))}</h2>
          <p class="week-meta">${l.venue ? `${icon('map-pin', 15)} ${esc(l.venue)} <span class="sep">·</span> ` : ''}${plural(l.courts.length, 'court')} × ${plural(l.timeSlots.length, 'start time')} = ${plural(totalSlots, 'match slot')} each week</p>
        </div>
        ${canManage() ? `<div class="week-panel-actions">
          <button type="button" class="btn btn-outline" data-action="open-manual-match" data-week="${wn}">${icon('plus', 16)} Add match</button>
          <button type="button" class="btn btn-primary" data-action="schedule-auto-week" data-week="${wn}" ${hasFinal ? 'disabled title="Week has final results — reopen them from a match first"' : ''}>${icon('sparkles', 16)} ${ms.length ? 'Re-run auto-schedule' : 'Auto-schedule week'}</button>
        </div>` : isArchived()
          ? ''
          : `<div class="week-panel-actions"><button type="button" class="btn btn-outline" data-action="open-auth">${icon('unlock', 16)} Organizer sign in</button></div>`}
      </div>
      ${hasFinal && canManage() ? `<div class="inline-note note-warn">${icon('lock', 16)}<span>Week ${wn} has final results. Reopen those matches before auto-scheduling or changing substitutes.</span></div>` : ''}
      <div class="week-stats">
        <div class="week-stat"><span>Matches</span><strong>${ms.length}</strong></div>
        <div class="week-stat"><span>Rounds used</span><strong>${roundsUsed}<small>/${l.timeSlots.length}</small></strong></div>
        <div class="week-stat"><span>Final results</span><strong>${finalCount}<small>/${ms.length}</small></strong></div>
        <div class="week-stat"><span>Match slots used</span><strong>${usedSlots}<small>/${totalSlots}</small></strong></div>
        <div class="week-stat"><span>Players available</span><strong>${totalAvail}<small>/${totalRoster}</small></strong></div>
      </div>
      ${renderScheduleSummary(w.scheduleSummary)}
    </section>
    <section class="schedule-section">
      <div class="section-head">
        <div><h2>Matchups by round</h2><p>Each round fills every available court at its start time before moving to the next round. Every team plays at most once per league night.</p></div>
        <span class="count-chip">${plural(ms.length, 'match', 'matches')} · ${plural(roundsUsed, 'round')}</span>
      </div>
      ${ms.length
        ? renderRoundGroups(ms)
        : `<div class="panel">${emptyState('calendar', `No matches yet for Week ${wn}`, canManage() ? 'Run the auto-scheduler to pair eligible teams, or add a match by hand.' : 'The organizer has not scheduled matches for this week yet.', emptyCta)}</div>`}
    </section>
    <section class="panel roster-panel">
      <div class="section-head">
        <div><h2>Availability &amp; substitutes</h2><p>${canManage() ? `Tap a player to mark them available or out for Week ${wn}. A sub covers a rostered player for this week only — the permanent roster does not change.` : `See who is available for Week ${wn} and which free agents are substituting.`}</p></div>
        <span class="count-chip">${totalAvail}/${totalRoster} players available</span>
      </div>
      ${!teams.length ? emptyState('users', 'No active teams yet', 'Create teams and fill their rosters to start tracking weekly availability.', canManage() ? `<a class="btn btn-primary" href="#/teams">${icon('plus', 16)} Create a team</a>` : '') : ''}
      ${teams.length && l.maxSubsPerWeek === 0 ? `<div class="inline-note note-info">${icon('info', 16)}<span>Weekly substitutes are turned off for this league (0 allowed per team each week).</span></div>` : ''}
      ${teams.length && canManage() && hasFinal ? `<div class="inline-note note-warn">${icon('lock', 16)}<span>Substitutes are locked because Week ${wn} already has final results. Availability can still be adjusted.</span></div>` : ''}
      <div class="roster-grid">${teams.map((t) => renderWeekTeamCard(t, w, hasFinal)).join('')}</div>
    </section>`;
  }

  // ── Courtside ──────────────────────────────────────────────────────────────

  function renderCourtside() {
    const all = S.data.matches || [];
    const ready = all.filter((m) => m.status !== 'final');
    const finals = all.filter((m) => m.status === 'final');
    const filter = ['ready', 'final', 'all'].includes(S.courtsideFilter) ? S.courtsideFilter : 'ready';
    const weekFilter = S.courtsideWeek === 'all' || S.courtsideWeek == null ? 'all' : Number(S.courtsideWeek);
    const weeks = S.data.weeks || [];
    const baseList = filter === 'ready' ? ready : filter === 'final' ? finals : all;
    const list = weekFilter === 'all' ? baseList : baseList.filter((m) => m.weekNumber === weekFilter);
    const groups = weeks.map((w) => ({ week: w, matches: list.filter((m) => m.weekNumber === w.weekNumber) })).filter((g) => g.matches.length);
    const statusTabs = [['ready', 'Ready to score', ready.length], ['final', 'Final results', finals.length], ['all', 'All matches', all.length]];
    const weekPills = [{ value: 'all', label: 'All weeks', count: baseList.length }].concat(weeks.map((w) => ({ value: w.weekNumber, label: `Week ${w.weekNumber}`, count: baseList.filter((m) => m.weekNumber === w.weekNumber).length })));

    let body = '';
    if (!all.length) {
      body = `<div class="panel">${emptyState('calendar', 'No matches scheduled yet', 'Once the schedule is built, every match shows up here for courtside scoring.', `<a class="btn btn-primary" href="#/schedule">${icon('calendar', 16)} Open schedule</a>`)}</div>`;
    } else if (!list.length) {
      body = filter === 'ready' && ready.length === 0
        ? `<div class="panel">${emptyState('check', 'All caught up', 'Every scheduled match has a final result. Switch to Final results to review scores, or reopen a match from its result page to correct it.', `<button type="button" class="btn btn-outline" data-action="courtside-status" data-status="final">${icon('list', 16)} View final results</button>`)}</div>`
        : `<div class="panel">${emptyState('search', 'No matches with these filters', 'Try another week or switch back to all matches.', `<button type="button" class="btn btn-outline" data-action="courtside-week" data-week="all">Show all weeks</button>`)}</div>`;
    } else {
      body = groups.map((g) => `<section class="courtside-week">
        <div class="courtside-week-head"><h2>Week ${g.week.weekNumber}</h2><span class="muted">${esc(fmtDateLong(g.week.date))}</span><span class="count-chip">${plural(g.matches.length, 'match', 'matches')} · ${plural(groupMatchesByRound(g.matches).length, 'round')}</span></div>
        ${renderRoundGroups(g.matches, `Week ${g.week.weekNumber} rounds`)}
      </section>`).join('');
    }

    return `${pageHead({
      eyebrow: 'Match day',
      title: 'Courtside scoring',
      subtitle: 'Open any match to enter game scores from the court. Matches are grouped by round so you can score one round at a time. Final results update team and player standings automatically.',
    })}
    ${all.length ? `<div class="filter-bar">
      <div class="segmented" role="tablist" aria-label="Match status">
        ${statusTabs.map(([key, label, count]) => `<button type="button" role="tab" aria-selected="${filter === key}" class="seg-btn ${filter === key ? 'is-active' : ''}" data-action="courtside-status" data-status="${key}">${esc(label)}<span class="seg-count">${count}</span></button>`).join('')}
      </div>
    </div>
    <div class="pill-scroll" role="group" aria-label="Filter by week">
      ${weekPills.map((p) => `<button type="button" class="filter-pill ${String(weekFilter) === String(p.value) ? 'is-active' : ''} ${p.count === 0 ? 'is-empty' : ''}" data-action="courtside-week" data-week="${p.value}">${esc(p.label)}<span>${p.count}</span></button>`).join('')}
    </div>` : ''}
    ${body}`;
  }

  // ── Standings ──────────────────────────────────────────────────────────────

  function rankClass(rank) { return rank === 1 ? 'rank-1' : rank === 2 ? 'rank-2' : rank === 3 ? 'rank-3' : 'rank-x'; }

  function renderStandings() {
    const l = league(); const table = S.data.standings || { teams: [], players: [], finalsCount: 0 };
    const view = S.standingsView === 'players' ? 'players' : 'teams';
    const hideZero = !!S.standingsHideZero;
    const teamRows = table.teams || [];
    const allPlayerRows = table.players || [];
    const playerRows = hideZero ? allPlayerRows.filter((p) => p.gamesPlayed > 0) : allPlayerRows;
    const finals = table.finalsCount || 0;
    const playedPlayers = allPlayerRows.filter((p) => p.gamesPlayed > 0).length;

    let tableHtml = '';
    if (view === 'teams') {
      tableHtml = teamRows.length
        ? `<div class="table-wrap"><table class="data-table standings-table">
            <thead><tr><th class="col-rank">#</th><th>Team</th><th class="num">GP</th><th class="num">W–L–D</th><th class="num">Pts</th><th class="num">Games</th><th class="num">Game +/-</th><th class="num col-optional">Pts +/-</th></tr></thead>
            <tbody>${teamRows.map((r) => `<tr class="${r.rank === 1 && r.played ? 'is-top' : ''}">
              <td class="col-rank"><span class="rank-badge ${r.played ? rankClass(r.rank) : 'rank-x'}">${r.rank}</span></td>
              <td><div class="table-team">${teamDot({ color: r.color }, 11)}<span class="table-name">${esc(r.name)}</span>${r.active ? '' : '<span class="tag tag-muted">Inactive</span>'}</div></td>
              <td class="num">${r.played}</td>
              <td class="num">${r.wins}–${r.losses}–${r.draws}</td>
              <td class="num"><strong class="pts-strong">${r.points}</strong></td>
              <td class="num">${r.gameWins}–${r.gameLosses}</td>
              <td class="num ${r.gameDiff > 0 ? 'pos' : r.gameDiff < 0 ? 'neg' : ''}">${signed(r.gameDiff)}</td>
              <td class="num col-optional ${r.pointDiff > 0 ? 'pos' : r.pointDiff < 0 ? 'neg' : ''}">${signed(r.pointDiff)}<small class="pfpa">${r.pointsFor}–${r.pointsAgainst}</small></td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : `<div class="panel">${emptyState('users', 'No teams yet', 'Create teams and fill rosters to see the team table.', `<a class="btn btn-primary" href="#/teams">${icon('plus', 16)} Build teams</a>`)}</div>`;
    } else {
      tableHtml = playerRows.length
        ? `<div class="table-wrap"><table class="data-table standings-table players-table">
            <thead><tr><th class="col-rank">#</th><th>Player</th><th>Team</th><th class="num">GP</th><th class="num">W</th><th class="num">L</th><th class="num">Win %</th><th class="num">Pt +/-</th></tr></thead>
            <tbody>${playerRows.map((p) => `<tr class="${p.rank === 1 && p.gamesPlayed ? 'is-top' : ''}">
              <td class="col-rank"><span class="rank-badge ${p.gamesPlayed ? rankClass(p.rank) : 'rank-x'}">${p.rank}</span></td>
              <td><div class="table-player">${avatar(p.name, p.teamColor || '#64748B', 'avatar-sm')}<span class="table-name">${esc(p.name)}</span>${p.active ? '' : '<span class="tag tag-muted">Inactive</span>'}</div></td>
              <td>${p.teamId ? teamChip(teamById(p.teamId)) : '<span class="muted small">Free agent</span>'}${p.subGames ? `<span class="tag tag-sub table-sub-tag">SUB ×${p.subGames}</span>` : ''}</td>
              <td class="num">${p.gamesPlayed}</td>
              <td class="num">${p.wins}</td>
              <td class="num">${p.losses}</td>
              <td class="num">${p.gamesPlayed ? pct(p.winPct) : '—'}</td>
              <td class="num ${p.pointDiff > 0 ? 'pos' : p.pointDiff < 0 ? 'neg' : ''}">${p.gamesPlayed ? signed(p.pointDiff) : '—'}</td>
            </tr>`).join('')}</tbody>
          </table></div>${hideZero && !playerRows.length ? '' : ''}`
        : `<div class="panel">${emptyState('user', hideZero && allPlayerRows.length ? 'No players have played yet' : 'No players yet', hideZero && allPlayerRows.length ? 'Finalize a match to start recording individual game results. Turn off the filter to see everyone in the pool.' : 'Add players to the league pool to track their individual game records.', `<button type="button" class="btn btn-outline" data-action="standings-hide-zero" aria-pressed="${hideZero}">${hideZero ? 'Show all players' : 'Open player pool'}</button>`)}</div>`;
    }

    const isEmptyLeague = !teamRows.length && !allPlayerRows.length;

    return `${pageHead({
      eyebrow: 'Leaderboard',
      title: 'Standings',
      subtitle: 'Team points come from final match results. Player records count every game played — including substitute appearances.',
    })}
    ${isEmptyLeague
      ? `<div class="panel">${emptyState('trophy', 'No standings yet', 'Create teams and add players, then finalize a match to light up the table.', `<a class="btn btn-primary" href="#/teams">${icon('users', 16)} Build teams</a><a class="btn btn-outline" href="#/players">${icon('user', 16)} Add players</a>`)}</div>`
      : `<div class="filter-bar">
          <div class="segmented" role="tablist" aria-label="Standings view">
            <button type="button" role="tab" aria-selected="${view === 'teams'}" class="seg-btn ${view === 'teams' ? 'is-active' : ''}" data-action="standings-view" data-view="teams">${icon('users', 15)} Team standings</button>
            <button type="button" role="tab" aria-selected="${view === 'players'}" class="seg-btn ${view === 'players' ? 'is-active' : ''}" data-action="standings-view" data-view="players">${icon('user', 15)} Player standings</button>
          </div>
          ${view === 'players' ? `<button type="button" class="toggle-chip ${hideZero ? 'is-active' : ''}" data-action="standings-hide-zero" aria-pressed="${hideZero}"><span class="toggle-box">${hideZero ? icon('check', 12) : ''}</span> Hide players with 0 games</button>` : ''}
        </div>
        <div class="standings-notes">
          <span class="note-chip">${icon('check', 15)} Counting ${plural(finals, 'final match', 'final matches')}</span>
          <span class="note-chip">${icon('trophy', 15)} Win ${l.winPoints} · Draw ${l.drawPoints} · Loss ${l.lossPoints} pts</span>
          <span class="note-chip">${icon('target', 15)} ${l.pointsToWin} pts, win by ${l.winBy} · ${plural(l.gamesPerMatch, 'game')} per team each week${l.scoringType === 'rally' ? ' · rally scoring' : ' · side-out scoring'}</span>
          ${view === 'players' && allPlayerRows.length ? `<span class="note-chip">${icon('user', 15)} ${playedPlayers} of ${allPlayerRows.length} players have played</span>` : ''}
        </div>
        <section class="standings-card panel">
          <div class="section-head">
            <div><h2>${view === 'teams' ? 'Team table' : 'Player table'}</h2><p>${view === 'teams' ? 'Sorted by points, wins, game differential, then point differential.' : 'Sorted by game wins, win percentage, point differential, then games played. Ties share the same ordering by name.'}</p></div>
          </div>
          ${tableHtml}
          <p class="table-hint muted small">${icon('info', 14)} On small screens, swipe the table sideways to see every column${finals ? '' : ' · No final matches yet — every row starts at zero'}.</p>
        </section>`}`;
  }

  // ── Teams & rosters ────────────────────────────────────────────────────────

  function renderTeams() {
    const l = league();
    const teams = S.data.teams || [];
    const players = S.data.players || [];
    const rostered = rosteredPlayerIds();
    const subbing = new Set((S.data.weeks || []).flatMap((w) => (w.subs || []).map((s) => s.inPlayerId)));
    const freeAgents = players.filter((p) => p.active !== false && !rostered.has(p.id) && !subbing.has(p.id));
    const active = teams.filter((t) => t.active !== false).length;
    const eligibleForSubs = players.filter((p) => p.active !== false && !rostered.has(p.id) && subbing.has(p.id)).length;

    const cards = teams.map((team) => {
      const rosterSize = (team.roster || []).length;
      const linked = (S.data.matches || []).filter((m) => m.homeTeamId === team.id || m.awayTeamId === team.id).length;
      const short = team.active !== false && rosterSize < l.minRosterSize;
      const pctWidth = Math.min(100, Math.round((rosterSize / Math.max(1, l.maxRosterSize)) * 100));
      const rosterRows = (team.roster || []).map((id) => {
        const p = playerById(id);
        const isCaptain = team.captainId === id;
        const isInactive = p.active === false;
        return `<li class="roster-row">
          ${avatar(p.name, team.color, 'avatar-sm')}
          <div class="roster-player">
            <div class="roster-name">${esc(p.name)}${isCaptain ? `<span class="tag tag-captain">${icon('crown', 12)} Captain</span>` : ''}${isInactive ? '<span class="tag tag-muted">Inactive</span>' : ''}</div>
            <div class="roster-meta">${p.dupr != null ? `<span>DUPR ${Number(p.dupr).toFixed(2)}</span>` : '<span>No DUPR</span>'}${p.gender ? `<span>${esc(GENDER_LABELS[p.gender] || p.gender)}</span>` : ''}</div>
          </div>
          ${canManage() ? `<button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="remove-roster" data-team="${esc(team.id)}" data-player="${esc(id)}" title="Remove from roster" aria-label="Remove ${esc(p.name)} from ${esc(team.name)}">${icon('x', 15)}</button>` : ''}
        </li>`;
      }).join('');

      let addBlock = '';
      if (canManage()) {
        if (rosterSize >= l.maxRosterSize) {
          addBlock = `<p class="roster-hint">${icon('info', 14)}<span>Roster is full at ${l.maxRosterSize} players. Raise the maximum in Setup or remove a player first.</span></p>`;
        } else if (freeAgents.length) {
          addBlock = `<form class="roster-add" data-form="roster-add">
            <input type="hidden" name="teamId" value="${esc(team.id)}">
            <label class="sr-only" for="add-${esc(team.id)}">Add a free agent to ${esc(team.name)}</label>
            <select id="add-${esc(team.id)}" name="playerId" required>
              <option value="">Add a free agent…</option>
              ${freeAgents.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.dupr != null ? ` · DUPR ${Number(p.dupr).toFixed(2)}` : ''}</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-sm btn-primary">${icon('plus', 14)} Add</button>
          </form>`;
        } else {
          addBlock = `<p class="roster-hint">${icon('info', 14)}<span>No free agents available. <a class="link-inline" href="#/players">Add players in the directory</a>${eligibleForSubs ? ' or remove a substitute assignment' : ''}.</span></p>`;
        }
      }

      return `<article class="team-card ${team.active === false ? 'is-inactive' : ''}" style="--tc:${esc(team.color)}">
        <header class="team-card-head">
          <div class="team-card-title">
            <span class="team-card-badge">${avatar(team.name, team.color, 'avatar-md')}</span>
            <div><h2>${esc(team.name)}</h2><div class="team-card-tags">
              ${team.active === false ? '<span class="tag tag-muted">Inactive</span>' : short ? `<span class="tag tag-warn">${icon('alert', 12)} Needs ${l.minRosterSize - rosterSize} more</span>` : `<span class="tag tag-ok">${icon('check', 12)} Roster ready</span>`}
              <span class="tag tag-muted">${rosterSize}/${l.maxRosterSize} players</span>
            </div></div>
          </div>
          ${canManage() ? `<div class="team-card-tools">
            <button type="button" class="btn btn-sm btn-outline" data-action="edit-team" data-id="${esc(team.id)}">${icon('pencil', 14)} Edit</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-team" data-id="${esc(team.id)}" ${linked ? 'disabled' : ''} title="${linked ? `Has ${plural(linked, 'match', 'matches')} — remove or reassign them first` : 'Delete team'}" aria-label="Delete ${esc(team.name)}">${icon('trash', 15)}</button>
          </div>` : ''}
        </header>
        <div class="roster-progress" aria-hidden="true"><span style="width:${pctWidth}%"></span></div>
        <p class="team-card-sub">${icon('users', 14)}<span>${plural(rosterSize, 'player')} · minimum ${l.minRosterSize} · ${l.minAvailablePerTeam} must be available each match${short ? ` · <strong>${l.minRosterSize - rosterSize} short of the minimum</strong>` : ''}</span></p>
        <ul class="roster-list">${rosterRows || '<li class="roster-empty muted small">No players yet. Add free agents from the player pool below.</li>'}</ul>
        ${addBlock}
      </article>`;
    }).join('');

    return `${pageHead({
      eyebrow: 'Rosters',
      title: 'Teams &amp; rosters',
      subtitle: 'Teams can carry more than two players. The auto-scheduler rotates everyone in and only schedules teams with enough available players each week.',
      actions: canManage() && teams.length ? `<button type="button" class="btn btn-primary" data-action="open-new-team">${icon('plus', 16)} New team</button>` : '',
    })}
    <div class="rules-strip">
      <span class="rule-pill">${icon('users', 15)} Roster ${l.minRosterSize}–${l.maxRosterSize} players per team</span>
      <span class="rule-pill">${icon('check', 15)} At least ${l.minAvailablePerTeam} available per match</span>
      <span class="rule-pill">${icon('swap', 15)} Up to ${plural(l.maxSubsPerWeek, 'sub')} per team each week</span>
      <span class="rule-pill">${icon('target', 15)} ${l.gameType === 'singles' ? '1 player' : '2 players'} per side each game</span>
    </div>
    ${!teams.length
      ? `<div class="panel">${emptyState('users', 'No teams yet', canManage() ? 'Create your first team, give it a colour, then add free agents from the player pool.' : 'The organizer hasn’t created any teams yet. Check back once rosters are built.', canManage() ? `<button type="button" class="btn btn-primary" data-action="open-new-team">${icon('plus', 16)} Create the first team</button>` : '')}</div>`
      : `<div class="teams-summary">
          <span class="count-chip">${plural(teams.length, 'team')} · ${active} active</span>
          <span class="count-chip">${plural(freeAgents.length, 'free agent')} ready to sign</span>
          ${subbing.size ? `<span class="count-chip">${plural(subbing.size, 'player')} on sub duty this week</span>` : ''}
        </div>
        <div class="teams-grid">${cards}</div>`}`;
  }

  // ── Players directory ──────────────────────────────────────────────────────

  function filteredPlayers() {
    const f = S.playerFilter; const q = String(f.q || '').trim().toLowerCase();
    const rostered = rosteredPlayerIds();
    return (S.data.players || []).filter((p) => {
      if (q && !p.name.toLowerCase().includes(q)) return false;
      if (f.status === 'active' && p.active === false) return false;
      if (f.status === 'inactive' && p.active !== false) return false;
      if (f.status === 'free' && rostered.has(p.id)) return false;
      if (f.status === 'rostered' && !rostered.has(p.id)) return false;
      if (f.team === 'free' && rostered.has(p.id)) return false;
      if (f.team !== 'all' && f.team !== 'free' && p.teamId !== f.team) return false;
      return true;
    });
  }

  function renderPlayersResults() {
    const all = S.data.players || [];
    const list = filteredPlayers();
    const teamsById = new Map((S.data.teams || []).map((t) => [t.id, t]));
    const cards = list.map((p) => {
      const team = p.teamId ? teamById(p.teamId) : null;
      const isCaptain = team && team.captainId === p.id;
      const reason = S.admin ? playerDeleteReason(p.id) : '';
      return `<article class="player-card ${p.active === false ? 'is-inactive' : ''}" style="--tc:${esc(team?.color || '#64748B')}">
        <header class="player-card-head">
          ${avatar(p.name, team?.color || '#64748B', 'avatar-md')}
          <div class="player-card-title">
            <strong>${esc(p.name)}</strong>
            <div class="player-card-tags">
              ${team ? `<span class="team-chip">${teamDot(team, 9)}<span>${esc(team.name)}</span></span>` : '<span class="tag tag-muted">Free agent</span>'}
              ${isCaptain ? `<span class="tag tag-captain">${icon('crown', 12)} Captain</span>` : ''}
              ${p.active === false ? '<span class="tag tag-muted">Inactive</span>' : ''}
            </div>
          </div>
        </header>
        <dl class="player-facts">
          <div><dt>DUPR</dt><dd>${p.dupr != null ? Number(p.dupr).toFixed(2) : '—'}</dd></div>
          <div><dt>Gender</dt><dd>${p.gender ? esc(GENDER_LABELS[p.gender] || p.gender) : '—'}</dd></div>
          <div><dt>Status</dt><dd>${p.active === false ? 'Inactive' : 'Active'}</dd></div>
        </dl>
        ${S.admin && (p.email || p.phone || p.notes) ? `<div class="player-contact">
          ${p.email ? `<span>${icon('mail', 14)} ${esc(p.email)}</span>` : ''}
          ${p.phone ? `<span>${icon('phone', 14)} ${esc(p.phone)}</span>` : ''}
          ${p.notes ? `<span class="player-notes">${icon('pencil', 14)} ${esc(p.notes)}</span>` : ''}
        </div>` : ''}
        ${canManage() ? `<footer class="player-card-actions">
          <button type="button" class="btn btn-sm btn-ghost" data-action="edit-player" data-id="${esc(p.id)}">${icon('pencil', 14)} Edit</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-player-active" data-id="${esc(p.id)}">${p.active === false ? 'Reactivate' : 'Deactivate'}</button>
          <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-player" data-id="${esc(p.id)}" title="${reason ? `Can't delete — ${reason}. Deactivate instead.` : `Delete ${esc(p.name)}`}" aria-label="Delete ${esc(p.name)}">${icon('trash', 15)}</button>
        </footer>` : ''}
      </article>`;
    }).join('');
    return `<div class="results-head"><span id="players-count" class="muted small">${list.length === all.length ? plural(all.length, 'player') : `${list.length} of ${plural(all.length, 'player')}`}</span>${list.length !== all.length ? `<button type="button" class="link-btn" data-action="clear-player-filters">Clear filters</button>` : ''}</div>
      ${list.length ? `<div class="players-grid">${cards}</div>` : `<div class="panel">${emptyState('search', all.length ? 'No players match these filters' : 'No players yet', all.length ? 'Try a different name, status or team.' : canManage() ? 'Add players to the pool. You can assign them to teams afterward or leave them as free agents for sub duty.' : 'The organizer hasn’t added players yet.', all.length ? `<button type="button" class="btn btn-outline" data-action="clear-player-filters">Clear filters</button>` : (canManage() ? `<button type="button" class="btn btn-primary" data-action="open-new-player">${icon('user-plus', 16)} Add your first player</button>` : ''))}</div>`}`;
  }

  function updatePlayersResults() {
    const wrap = $('#players-results'); if (wrap) wrap.innerHTML = renderPlayersResults();
  }

  function renderPlayers() {
    const l = league();
    const players = S.data.players || [];
    const rostered = rosteredPlayerIds();
    const activeCount = players.filter((p) => p.active !== false).length;
    const freeCount = players.filter((p) => p.active !== false && !rostered.has(p.id)).length;
    const f = S.playerFilter;
    const teams = S.data.teams || [];
    const statusOpts = [['all', 'All statuses'], ['active', 'Active'], ['inactive', 'Inactive'], ['free', 'Free agents'], ['rostered', 'On a team']];
    const teamOpts = [['all', 'All teams'], ['free', 'Free agents']].concat(teams.map((t) => [t.id, t.name]));
    return `${pageHead({
      eyebrow: 'Directory',
      title: 'Players',
      subtitle: 'Everyone in the league pool — rostered players, captains and free agents available as weekly substitutes.',
      actions: canManage() && players.length ? `<button type="button" class="btn btn-primary" data-action="open-new-player">${icon('user-plus', 16)} Add player</button>` : '',
    })}
    <div class="rules-strip">
      <span class="rule-pill">${icon('user', 15)} ${plural(players.length, 'player')} in the pool</span>
      <span class="rule-pill">${icon('check', 15)} ${activeCount} active</span>
      <span class="rule-pill">${icon('swap', 15)} ${plural(freeCount, 'free agent')} can sub</span>
      <span class="rule-pill">${icon('lock', 15)} Contact details${S.admin ? ' visible in organizer mode' : ' private to organizers'}</span>
    </div>
    ${players.length ? `<div class="toolbar panel">
      <div class="search-box">${icon('search', 17)}<input id="player-search" type="search" placeholder="Search players by name…" value="${esc(f.q)}" aria-label="Search players by name" autocomplete="off"></div>
      <label class="select-field"><span class="sr-only">Status</span><select id="player-status" aria-label="Filter by status">${statusOpts.map(([v, label]) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="select-field"><span class="sr-only">Team</span><select id="player-team" aria-label="Filter by team">${teamOpts.map(([v, label]) => `<option value="${esc(v)}" ${f.team === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
    </div>` : ''}
    <div id="players-results">${renderPlayersResults()}</div>`;
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  function rulesCard(iconName, title, rows) {
    return `<section class="panel review-card">
      <div class="review-head"><h3>${icon(iconName, 17)} ${esc(title)}</h3></div>
      <dl class="review-dl">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>
    </section>`;
  }

  function renderSetup() {
    const l = league();
    const archived = l.status === 'archived';
    if (!S.admin || archived) {
      const endDate = addDaysISO(l.startDate, (l.weeks - 1) * 7);
      return `${pageHead({
        eyebrow: archived ? 'Archived league rules' : 'League rules',
        title: 'Setup',
        subtitle: archived ? 'This season is archived. Its rules are kept for reference — reopen the season to edit them.' : 'How this league plays. Only an organizer with the PIN can change these settings.',
        actions: S.admin ? '' : `<button type="button" class="btn btn-primary" data-action="open-auth">${icon('unlock', 16)} Organizer sign in</button>`,
      })}
      <div class="setup-grid">
        ${rulesCard('calendar', 'Season & venue', [
          ['Season', esc(l.season || '—')],
          ['Venue', esc(l.venue || '—')],
          ['First league night', esc(fmtDate(l.startDate, { weekday: true, year: true }))],
          ['Length', `${plural(l.weeks, 'weekly league night')} · ends ${esc(fmtDate(endDate, { weekday: true, year: true }))}`],
        ])}
        ${rulesCard('target', 'Format & scoring', [
          ['Game type', `${l.gameType === 'singles' ? 'Singles' : 'Doubles'} · ${l.playersPerGame} player${l.playersPerGame > 1 ? 's' : ''} per side`],
          ['Games per team each week', plural(l.gamesPerMatch, 'game')],
          ['Game target', `${l.pointsToWin} points, win by ${l.winBy}`],
          ['Scoring style', l.scoringType === 'rally' ? 'Rally scoring' : 'Side-out scoring'],
          ['Team points', `Win ${l.winPoints} · Draw ${l.drawPoints} · Loss ${l.lossPoints}`],
        ])}
        ${rulesCard('users', 'Rosters & match night', [
          ['Roster size', `${l.minRosterSize}–${l.maxRosterSize} players per team`],
          ['Available per match', `At least ${l.minAvailablePerTeam} available including subs`],
          ['Weekly substitutes', l.maxSubsPerWeek ? `Up to ${plural(l.maxSubsPerWeek, 'sub')} per team each week` : 'Turned off'],
          ['Courts', esc((l.courts || []).join(', ') || '—')],
          ['Start times', esc((l.timeSlots || []).map(fmtTime).join(', ') || '—')],
        ])}
        <div class="inline-note note-info setup-note span-all">${icon('lock', 16)}<span>${archived ? 'The season has ended, so these settings are locked. Use “Reopen season” in the banner above to make changes again.' : 'Settings are read-only for public viewers. Organizers unlock with the PIN to edit them, and the server blocks changes that would break scheduled matches.'}</span></div>
      </div>`;
    }
    ensureWizard();
    return `${pageHead({
      eyebrow: 'Organizer setup',
      title: 'League setup',
      subtitle: 'Shape the season, scoring rules and match-night requirements. Nothing changes until you save on the review step.',
    })}
    ${renderWizard()}
    <section class="panel danger-zone end-season-panel">
      <div class="section-head">
        <div><h2>${icon('flag', 18)} End the season</h2><p>Close “${esc(l.name)}” and crown the season champion from the final standings. Ended leagues become read-only archives that stay available to revisit, and you can reopen the season later if you need to fix something.</p></div>
      </div>
      <div class="end-season-actions">
        <button type="button" class="btn btn-danger-outline" data-action="end-season" data-id="${esc(l.id)}">${icon('flag', 16)} End season &amp; crown champion</button>
      </div>
    </section>`;
  }

  function renderLeagues() {
    const all = S.leagues || [];
    const active = all.filter((lg) => lg.status !== 'archived');
    const archived = all.filter((lg) => lg.status === 'archived');
    const card = (lg) => {
      const current = lg.id === S.leagueId;
      const ch = lg.champion;
      const ended = lg.endedAt ? fmtDate(new Date(lg.endedAt).toISOString().slice(0, 10), { year: true }) : '';
      return `<article class="league-card panel ${current ? 'is-current' : ''} ${lg.status === 'archived' ? 'is-archived' : ''}">
        <div class="league-card-head">
          <div class="league-card-title">
            <p class="eyebrow">${lg.status === 'archived' ? `Ended season${ended ? ` · ${esc(ended)}` : ''}` : 'Active season'}${current ? ' · Viewing' : ''}</p>
            <h3>${esc(lg.name)}</h3>
            <p class="muted small">${esc([lg.season, lg.venue, plural(lg.weeks, 'week')].filter(Boolean).join(' · '))}</p>
          </div>
          <span class="tag ${lg.status === 'archived' ? 'tag-muted' : 'tag-ok'}">${lg.status === 'archived' ? `${icon('archive', 12)} Archived` : `${icon('dot', 10)} Active`}</span>
        </div>
        ${lg.status === 'archived' && ch
          ? `<div class="league-champion">${icon('trophy', 16)}<span><strong>${esc(ch.name)}</strong> — season champion · ${esc(championRecord(ch))}</span></div>`
          : lg.status === 'archived'
            ? '<p class="muted small">Season ended without any finalized matches.</p>'
            : ''}
        <div class="league-card-foot">
          ${current ? `<span class="muted small">You are viewing this league</span>` : `<button type="button" class="btn btn-sm btn-primary" data-action="switch-league" data-id="${esc(lg.id)}">${icon(lg.status === 'archived' ? 'archive' : 'arrow-right', 14)} ${lg.status === 'archived' ? 'Revisit archive' : 'Open league'}</button>`}
          ${lg.status !== 'archived' && S.admin ? `<button type="button" class="btn btn-sm btn-outline" data-action="end-season" data-id="${esc(lg.id)}">${icon('flag', 14)} End season</button>` : ''}
        </div>
      </article>`;
    };
    return `${pageHead({
      eyebrow: 'Leagues',
      title: 'Leagues & seasons',
      subtitle: 'Run multiple leagues at the same time. Ending a season crowns its champion and archives it — archived leagues stay available to revisit any time.',
      actions: `<button type="button" class="btn btn-primary" data-action="new-league">${icon('plus', 16)} New league</button>`,
    })}
    <section class="leagues-section">
      <div class="section-head"><div><h2>Active leagues</h2><p>${active.length ? `${plural(active.length, 'league')} in progress` : 'No active leagues'}</p></div></div>
      ${active.length
        ? `<div class="leagues-grid">${active.map(card).join('')}</div>`
        : `<div class="panel">${emptyState('folders', 'No active leagues', 'Start a new league — the wizard sets up the season, teams and schedule rules.', `<button type="button" class="btn btn-primary" data-action="new-league">${icon('plus', 16)} New league</button>`)}</div>`}
    </section>
    <section class="leagues-section">
      <div class="section-head"><div><h2>Archived leagues</h2><p>${archived.length ? 'Ended seasons kept for the record' : 'Ended seasons will appear here'}</p></div></div>
      ${archived.length
        ? `<div class="leagues-grid">${archived.map(card).join('')}</div>`
        : `<div class="panel"><p class="muted small empty-inline">${icon('archive', 15)} No archived seasons yet. End a season from Setup or the card above to archive it.</p></div>`}
    </section>`;
  }

  function renderNewLeague() {
    if (!S.admin) {
      return `${pageHead({
        eyebrow: 'Leagues',
        title: 'Create a new league',
        subtitle: 'Only an organizer with the PIN can create a league.',
        actions: `<a class="btn btn-outline" href="#/leagues">${icon('arrow-left', 16)} All leagues</a>`,
      })}
      <div class="panel">${emptyState('lock', 'Organizer access needed', 'Unlock with the organizer PIN to create a new league.', `<button type="button" class="btn btn-primary" data-action="open-auth">${icon('unlock', 16)} Organizer sign in</button>`)}</div>`;
    }
    if (!S.wizard || S.wizard.mode !== 'create') S.wizard = { mode: 'create', step: 0, draft: defaultWizardDraft() };
    const current = league();
    return `${pageHead({
      eyebrow: 'Leagues · New',
      title: 'Create a new league',
      subtitle: current
        ? `Start a fresh season with its own players, teams and schedule. “${current.name}” keeps running as-is.`
        : 'Start a fresh season with its own players, teams and schedule.',
      actions: `<a class="btn btn-outline" href="#/leagues">${icon('arrow-left', 16)} All leagues</a>`,
    })}
    ${renderWizard()}`;
  }

  function wizardNext() {
    if (!S.wizard) return;
    syncWizardDraft();
    const err = validateWizardStep(S.wizard.step);
    if (err) { showWizardError(err); return; }
    showWizardError('');
    S.wizard.step = Math.min(3, S.wizard.step + 1);
    render();
    window.scrollTo(0, 0);
  }

  function wizardBack() {
    if (!S.wizard) return;
    syncWizardDraft();
    S.wizard.step = Math.max(0, S.wizard.step - 1);
    render();
    window.scrollTo(0, 0);
  }

  function wizardJump(target) {
    if (!S.wizard) return;
    syncWizardDraft();
    const step = clamp(Number(target) || 0, 0, 3);
    if (step > S.wizard.step) {
      for (let i = 0; i < step; i += 1) {
        const err = validateWizardStep(i);
        if (err) { S.wizard.step = i; render(); showWizardError(err); return; }
      }
    }
    S.wizard.step = step;
    render();
  }

  function addCourtFromInput() {
    if (!S.wizard) return;
    syncWizardDraft();
    const input = $('#wizard-court-input');
    const raw = String(input?.value || '').trim().replace(/\s+/g, ' ');
    if (!raw) { showWizardError('Type a court name first, e.g. Court 3.'); return; }
    if (raw.length > 40) { showWizardError('Court names must be 40 characters or fewer.'); return; }
    const draft = S.wizard.draft;
    if ((draft.courts || []).length >= 12) { showWizardError('A league can use up to 12 courts.'); return; }
    if ((draft.courts || []).some((c) => c.toLowerCase() === raw.toLowerCase())) { showWizardError(`"${raw}" is already listed.`); return; }
    draft.courts = [...(draft.courts || []), raw];
    render();
    const again = $('#wizard-court-input'); if (again) again.focus();
  }

  function addTimeFromInput() {
    if (!S.wizard) return;
    syncWizardDraft();
    const input = $('#wizard-time-input');
    const t = String(input?.value || '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) { showWizardError('Choose a valid start time.'); return; }
    const draft = S.wizard.draft;
    if ((draft.timeSlots || []).length >= 12) { showWizardError('A league can use up to 12 start times.'); return; }
    if ((draft.timeSlots || []).includes(t)) { showWizardError(`${fmtTime(t)} is already listed.`); return; }
    draft.timeSlots = [...(draft.timeSlots || []), t].sort();
    render();
    const again = $('#wizard-time-input'); if (again) again.focus();
  }

  async function submitWizard() {
    if (!S.wizard) return;
    syncWizardDraft();
    const invalid = validateWholeWizard();
    if (invalid) {
      if (S.wizard.step !== invalid.step) { S.wizard.step = invalid.step; render(); }
      showWizardError(invalid.message);
      return;
    }
    const editing = S.wizard.mode === 'setup';
    const body = buildLeaguePayload(S.wizard.draft);
    clearWizardSubmitBusy(true);
    try {
      const res = editing
        ? await mutate('/league', { method: 'PUT', body })
        : await mutate('/leagues', { method: 'POST', body });
      S.wizard = null;
      S.scheduleWeek = null;
      toast(res.message || (editing ? 'League settings saved.' : 'League created. Add players and build your teams next.'));
      const target = editing ? '#/home' : '#/players';
      if (location.hash === target) { render(); window.scrollTo(0, 0); } else { location.hash = target; }
    } catch (err) {
      clearWizardSubmitBusy(false);
      showWizardError(err.message || 'Could not save the league.');
    }
  }

  function clearWizardSubmitBusy(busy) {
    const btn = $('[data-submit-wizard]'); if (!btn) return;
    if (busy) {
      btn.dataset.label = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `${icon('refresh', 16)} Saving…`;
    } else {
      btn.disabled = false;
      if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
    }
  }

  // ── Form helpers ───────────────────────────────────────────────────────────

  function formObject(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name || el.disabled) continue;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else out[el.name] = el.value;
    }
    return out;
  }
  function dismissModal() {
    if (!S.modal || S.modalBusy) return;
    const m = S.modal;
    closeModal(true);
    if (m.type === 'confirm' && typeof m.resolve === 'function') m.resolve(false);
  }
  function confirmYes() {
    const m = S.modal; if (!m || m.type !== 'confirm') return;
    const resolve = m.resolve;
    closeModal(true);
    if (typeof resolve === 'function') resolve(true);
  }
  async function runModalSubmit(fn) {
    if (S.modalBusy) return;
    clearModalError();
    setModalBusy(true);
    try { await fn(); } catch (err) {
      setModalBusy(false);
      showModalError(err?.message || 'Something went wrong. Please try again.');
    }
  }

  // ── Modal form submissions ──────────────────────────────────────────────────

  async function submitAuthForm(form) {
    const pin = String(form.elements.pin?.value || '').trim();
    if (!pin) { showModalError('Enter the organizer PIN.'); form.elements.pin?.focus(); return; }
    await runModalSubmit(async () => {
      await unlockWithPin(pin);
      closeModal(true);
      toast('Organizer mode unlocked.');
      if (S.route.name === 'score') {
        // Re-open the console with admin rights so an unsaved local draft can be restored.
        S.scoring = null; render();
      } else render();
    });
  }

  async function submitTeamForm(form) {
    const v = formObject(form);
    const id = String(v.id || '');
    const name = String(v.name || '').trim();
    if (!name) { showModalError('Give the team a name.'); form.elements.name?.focus(); return; }
    const body = { name, color: String(v.color || '') };
    if (id) { body.captainId = v.captainId || ''; body.active = !!v.active; }
    await runModalSubmit(async () => {
      const res = id
        ? await mutate(`/teams/${encodeURIComponent(id)}`, { method: 'PUT', body })
        : await mutate('/teams', { method: 'POST', body });
      closeModal(true);
      toast(res.message || 'Team saved.');
      render();
    });
  }

  async function submitPlayerForm(form) {
    const v = formObject(form);
    const id = String(v.id || '');
    const name = String(v.name || '').trim();
    if (!name) { showModalError('Give the player a name.'); form.elements.name?.focus(); return; }
    const body = {
      name, dupr: String(v.dupr ?? '').trim(), gender: v.gender || '',
      email: String(v.email || '').trim(), phone: String(v.phone || '').trim(), notes: String(v.notes || '').trim(),
    };
    if (id) body.active = !!v.active;
    await runModalSubmit(async () => {
      const res = id
        ? await mutate(`/players/${encodeURIComponent(id)}`, { method: 'PUT', body })
        : await mutate('/players', { method: 'POST', body });
      closeModal(true);
      toast(res.message || 'Player saved.');
      render();
    });
  }

  async function submitSubForm(form) {
    const v = formObject(form);
    const weekNumber = Number(v.weekNumber);
    if (!v.outPlayerId || !v.inPlayerId) { showModalError('Choose the player who is out and the substitute coming in.'); return; }
    if (v.outPlayerId === v.inPlayerId) { showModalError('A player cannot substitute for themselves.'); return; }
    await runModalSubmit(async () => {
      const res = await mutate(`/weeks/${weekNumber}/subs`, {
        method: 'POST',
        body: { teamId: v.teamId, outPlayerId: v.outPlayerId, inPlayerId: v.inPlayerId },
      });
      closeModal(true);
      toast(res.message || 'Substitute assigned.');
      render();
    });
  }

  async function submitManualMatch(form) {
    const v = formObject(form);
    const weekNumber = Number(v.weekNumber);
    const time = String(v.time || '');
    const court = String(v.court || '');
    if (!v.homeTeamId || !v.awayTeamId) { showModalError('Choose both teams.'); return; }
    if (v.homeTeamId === v.awayTeamId) { showModalError('Choose two different teams.'); return; }
    if (!time) { showModalError('Choose a start time.'); return; }
    if (!court) { showModalError('Choose a court.'); return; }
    await runModalSubmit(async () => {
      const res = await mutate(`/weeks/${weekNumber}/matches`, {
        method: 'POST',
        body: { homeTeamId: v.homeTeamId, awayTeamId: v.awayTeamId, time, court },
      });
      closeModal(true);
      toast(res.message || 'Match added.');
      render();
    });
  }

  // ── Action handlers ─────────────────────────────────────────────────────────

  function requireAdmin(message) {
    if (isArchived()) {
      toast(`${league().name} is archived. Reopen the season before making changes.`, 'info');
      return false;
    }
    if (S.admin) return true;
    openAuthModal(message || 'Unlock organizer mode to make changes.');
    return false;
  }

  async function actionLockAdmin() {
    clearPinAndLock();
    S.wizard = null;
    if (S.route.name === 'score') S.scoring = null;
    try {
      const d = await api('/bootstrap', { withPin: false });
      setData(d);
    } catch { /* keep showing what we already have */ }
    S.admin = false;
    toast('Organizer mode locked. Contact details are hidden again.', 'info');
    render();
  }

  async function actionRefreshData() {
    S.booted = false;
    renderLoading();
    await loadLeague({ initial: true });
  }

  async function actionSwitchLeague(el) {
    const id = el.dataset.id;
    if (!id || id === S.leagueId) return;
    S.leagueId = id;
    lsSet('dinkleague_league', id);
    S.wizard = null; S.scoring = null; S.scheduleWeek = null; S.scoreBanner = null;
    S.courtsideFilter = 'ready'; S.courtsideWeek = 'all'; S.playerFilter = { q: '', status: 'all', team: 'all' };
    try {
      const d = await fetchBootstrap();
      if (!S.admin && S.pin) { S.pin = ''; ssSet('dinkleague_pin', null); }
      S.loadError = null;
      S.booted = true;
      applyRoute();
      render();
      window.scrollTo(0, 0);
      toast(`Viewing ${league()?.name || 'league'}.`);
    } catch (err) {
      toast(err.message || 'Could not open that league.', 'error');
    }
  }

  async function actionEndSeason(el) {
    if (!requireAdmin('Unlock organizer mode to end the season.')) return;
    const id = el.dataset.id || S.leagueId;
    const lg = (S.leagues || []).find((x) => x.id === id) || (league()?.id === id ? league() : null);
    if (!lg) return;
    const isCurrent = lg.id === S.leagueId;
    const teams = isCurrent ? (S.data.standings?.teams || []) : [];
    const leader = teams.find((t) => t.played > 0) || null;
    const pending = isCurrent ? (S.data.matches || []).filter((m) => m.status !== 'final').length : 0;
    const parts = [];
    if (leader) parts.push(`${leader.name} currently leads with ${plural(leader.points, 'pt')} (${leader.wins}W–${leader.losses}L${leader.draws ? `–${leader.draws}D` : ''}) and will be crowned champion if the season ends now.`);
    else parts.push('No final matches have been recorded, so no champion will be crowned.');
    if (pending) parts.push(`${plural(pending, 'scheduled match', 'scheduled matches')} ${pending === 1 ? 'is' : 'are'} not final yet and will not count.`);
    parts.push('The league becomes a read-only archive that you can revisit any time, and you can reopen the season later if you need to.');
    const ok = await confirmDialog({
      eyebrow: 'End season',
      title: `End “${lg.name}”?`,
      message: parts.join(' '),
      confirmLabel: 'End season & crown champion',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/leagues/${encodeURIComponent(lg.id)}/end`, { method: 'POST', body: {} });
      toast(res.message || 'Season ended.');
      render();
      window.scrollTo(0, 0);
    } catch (err) {
      toast(err.message || 'Could not end the season.', 'error');
    }
  }

  async function actionReopenSeason() {
    if (!S.admin) { openAuthModal('Unlock organizer mode to reopen the season.'); return; }
    const l = league();
    if (!l || l.status !== 'archived') return;
    const ok = await confirmDialog({
      eyebrow: 'Reopen season',
      title: `Reopen “${l.name}”?`,
      message: 'The season becomes active again and its champion is cleared. You can edit scores, rosters and settings again — end the season again when you are done.',
      confirmLabel: 'Reopen season',
    });
    if (!ok) return;
    try {
      const res = await mutate(`/leagues/${encodeURIComponent(l.id)}/reopen`, { method: 'POST', body: {} });
      toast(res.message || 'Season reopened.');
      render();
    } catch (err) {
      toast(err.message || 'Could not reopen the season.', 'error');
    }
  }

  async function actionToggleAvailability(el) {
    if (!canManage() || S.availBusy) return;
    const wn = Number(el.dataset.week); const pid = el.dataset.player;
    const week = weekByNumber(wn); if (!week || !pid) return;
    const team = (S.data.teams || []).find((t) => effectiveRosterIds(t, week).includes(pid));
    if (!team) return;
    const isAvail = availableForTeam(team, week).includes(pid);
    S.availBusy = true;
    try {
      const res = await mutate(`/weeks/${wn}/availability`, { method: 'PATCH', body: { playerId: pid, available: !isAvail } });
      S.availBusy = false;
      toast(res.message || 'Availability updated.', isAvail ? 'info' : 'success');
      render();
    } catch (err) {
      S.availBusy = false;
      toast(err.message || 'Could not update availability.', 'error');
      render();
    }
  }

  async function actionAutoScheduleWeek(el) {
    if (!requireAdmin('Unlock organizer mode to auto-schedule matches.')) return;
    const wn = Number(el.dataset.week); if (!wn) return;
    const existing = matchesForWeek(wn);
    if (existing.some((m) => m.status === 'final')) {
      toast(`Week ${wn} already has final results. Reopen those matches before auto-scheduling.`, 'error');
      return;
    }
    if (existing.length) {
      const ok = await confirmDialog({
        eyebrow: `Week ${wn}`,
        title: 'Re-run the auto-scheduler?',
        message: `This replaces all ${plural(existing.length, 'non-final match', 'non-final matches')} currently in Week ${wn} with a fresh set of pairings built from current rosters, availability and subs.`,
        confirmLabel: 'Re-run auto-schedule',
      });
      if (!ok) return;
    }
    try {
      el.disabled = true;
      const res = await mutate(`/weeks/${wn}/auto-schedule`, { method: 'POST', body: {} });
      toast(res.message || `Week ${wn} auto-scheduled.`);
      render();
    } catch (err) {
      toast(err.message || 'Could not auto-schedule this week.', 'error');
      render();
    }
  }

  async function actionDeleteMatch(el) {
    if (!requireAdmin('Unlock organizer mode to remove matches.')) return;
    const match = IDX.matches.get(el.dataset.id); if (!match) return;
    const homeTeam = teamById(match.homeTeamId); const awayTeam = teamById(match.awayTeamId);
    const ok = await confirmDialog({
      eyebrow: `Week ${match.weekNumber} · ${fmtTime(match.time)} · ${match.court}`,
      title: 'Remove this match?',
      message: `${homeTeam.name} vs ${awayTeam.name} will be removed from the Week ${match.weekNumber} schedule. Any unsaved or draft scores for it are removed too.`,
      confirmLabel: 'Remove match', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/matches/${encodeURIComponent(match.id)}`, { method: 'DELETE' });
      removeDraft(match.id);
      toast(res.message || 'Match removed.');
      render();
    } catch (err) { toast(err.message || 'Could not remove the match.', 'error'); }
  }

  async function actionDeleteTeam(el) {
    if (!requireAdmin('Unlock organizer mode to delete teams.')) return;
    const team = teamById(el.dataset.id);
    const linked = (S.data.matches || []).filter((m) => m.homeTeamId === team.id || m.awayTeamId === team.id).length;
    if (linked) { toast(`${team.name} has ${plural(linked, 'match', 'matches')} on the calendar. Remove or re-schedule those matches first.`, 'error'); return; }
    const rosterCount = (team.roster || []).length;
    const ok = await confirmDialog({
      eyebrow: 'Delete team',
      title: `Delete ${team.name}?`,
      message: `${rosterCount ? `${plural(rosterCount, 'player')} on this roster will return to the free-agent pool. ` : ''}Weekly substitute assignments for the team are cleared. This cannot be undone.`,
      confirmLabel: 'Delete team', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/teams/${encodeURIComponent(team.id)}`, { method: 'DELETE' });
      toast(res.message || 'Team deleted.');
      render();
    } catch (err) { toast(err.message || 'Could not delete the team.', 'error'); }
  }

  async function actionRemoveRoster(el) {
    if (!requireAdmin('Unlock organizer mode to change rosters.')) return;
    const team = teamById(el.dataset.team); const p = playerById(el.dataset.player);
    const subWeeks = (S.data.weeks || []).filter((w) => (w.subs || []).some((s) => s.teamId === team.id && s.outPlayerId === p.id));
    const ok = await confirmDialog({
      eyebrow: `${team.name} roster`,
      title: `Remove ${p.name} from ${team.name}?`,
      message: `${p.name} returns to the free-agent pool.${subWeeks.length ? ` Their ${subWeeks.map((w) => `Week ${w.weekNumber}`).join(', ')} substitute assignment${subWeeks.length > 1 ? 's are' : ' is'} also removed.` : ''}${team.captainId === p.id ? ' They also stop being captain.' : ''}`,
      confirmLabel: 'Remove from roster', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/teams/${encodeURIComponent(team.id)}/roster/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      toast(res.message || 'Player removed from roster.');
      render();
    } catch (err) { toast(err.message || 'Could not remove the player from the roster.', 'error'); }
  }

  async function actionDeleteSub(el) {
    if (!requireAdmin('Unlock organizer mode to change substitutes.')) return;
    const wn = Number(el.dataset.week); const week = weekByNumber(wn);
    const sub = (week?.subs || []).find((s) => s.id === el.dataset.id); if (!sub) return;
    const team = teamById(sub.teamId);
    const ok = await confirmDialog({
      eyebrow: `Week ${wn} · ${team.name}`,
      title: 'Remove this substitute?',
      message: `${playerById(sub.inPlayerId).name} will no longer replace ${playerById(sub.outPlayerId).name} on ${team.name} in Week ${wn}. ${playerById(sub.outPlayerId).name} stays on the permanent roster.`,
      confirmLabel: 'Remove substitute', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/weeks/${wn}/subs/${encodeURIComponent(sub.id)}`, { method: 'DELETE' });
      toast(res.message || 'Substitute removed.');
      render();
    } catch (err) { toast(err.message || 'Could not remove the substitute.', 'error'); }
  }

  async function actionTogglePlayerActive(el) {
    if (!requireAdmin('Unlock organizer mode to change player status.')) return;
    const p = playerById(el.dataset.id);
    const next = p.active === false;
    try {
      const res = await mutate(`/players/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { active: next } });
      toast(res.message || (next ? 'Player reactivated.' : 'Player deactivated.'));
      render();
    } catch (err) { toast(err.message || 'Could not update the player.', 'error'); }
  }

  async function actionDeletePlayer(el) {
    if (!requireAdmin('Unlock organizer mode to delete players.')) return;
    const p = playerById(el.dataset.id);
    const reason = playerDeleteReason(p.id);
    if (reason) {
      toast(`${p.name} is ${reason}, so they can’t be deleted. Deactivate them instead to keep their history.`, 'info');
      return;
    }
    const ok = await confirmDialog({
      eyebrow: 'Player pool',
      title: `Delete ${p.name}?`,
      message: 'They have no roster, substitute or match history, so they can be removed from the player pool permanently.',
      confirmLabel: 'Delete player', danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate(`/players/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      toast(res.message || 'Player removed.');
      render();
    } catch (err) { toast(err.message || 'Could not delete the player.', 'error'); }
  }

  // ── Wizard control events ───────────────────────────────────────────────────

  function refreshWizardChoiceUi() {
    if (!S.wizard) return;
    const d = S.wizard.draft;
    for (const card of $$('.choice-card')) {
      const input = card.querySelector('input[type="radio"]');
      if (input) card.classList.toggle('is-selected', input.checked);
    }
    for (const opt of $$('.segment-opt')) {
      const input = opt.querySelector('input[type="radio"]');
      if (input) opt.classList.toggle('is-selected', input.checked);
    }
    for (const pill of $$('.quick-pill')) pill.classList.toggle('is-active', Number(pill.dataset.value) === Number(d.pointsToWin));
  }

  function handleWizardFieldChange(target) {
    if (!S.wizard) return;
    syncWizardDraft();
    updateWizardPreview();
    refreshWizardChoiceUi();
    if (target.dataset.kind === 'int') {
      // Reflect any dependent values that syncWizardDraft clamped (roster minimums etc.).
      for (const el of $$('[data-wizard-field][data-kind="int"]')) {
        const key = el.dataset.wizardField;
        const v = S.wizard.draft[key];
        if (v !== '' && v != null && String(v) !== String(el.value) && document.activeElement !== el) el.value = v;
      }
    }
    showWizardError('');
  }

  function wizardQuickPoints(value) {
    if (!S.wizard) return;
    syncWizardDraft();
    S.wizard.draft.pointsToWin = Number(value);
    const input = $('[data-wizard-field="pointsToWin"]');
    if (input) input.value = String(value);
    refreshWizardChoiceUi();
    showWizardError('');
  }

  // ── Click actions ───────────────────────────────────────────────────────────

  async function runAction(el, ev) {
    const action = el.dataset.action;
    switch (action) {
      case 'lock-admin': await actionLockAdmin(); break;
      case 'open-auth': openAuthModal(); break;
      case 'close-modal': dismissModal(); break;
      case 'modal-backdrop': dismissModal(); break;
      case 'confirm-yes': confirmYes(); break;
      case 'confirm-no': dismissModal(); break;
      case 'refresh-data': await actionRefreshData(); break;

      case 'new-league': location.hash = '#/new-league'; break;
      case 'switch-league': await actionSwitchLeague(el); break;
      case 'end-season': await actionEndSeason(el); break;
      case 'reopen-season': await actionReopenSeason(); break;

      case 'wizard-step': wizardJump(Number(el.dataset.step)); break;
      case 'wizard-quick-points': wizardQuickPoints(el.dataset.value); break;
      case 'wizard-remove-court':
        if (!S.wizard) break;
        syncWizardDraft(); S.wizard.draft.courts.splice(Number(el.dataset.index), 1); showWizardError(''); render(); break;
      case 'wizard-remove-time':
        if (!S.wizard) break;
        syncWizardDraft(); S.wizard.draft.timeSlots.splice(Number(el.dataset.index), 1); showWizardError(''); render(); break;
      case 'wizard-add-court': addCourtFromInput(); break;
      case 'wizard-add-time': addTimeFromInput(); break;
      case 'wizard-back': wizardBack(); break;
      case 'wizard-next': wizardNext(); break;

      case 'open-new-team':
        if (!requireAdmin('Unlock organizer mode to create teams.')) break;
        openModal({ type: 'team', mode: 'create' }); break;
      case 'edit-team':
        if (!requireAdmin('Unlock organizer mode to edit teams.')) break;
        if (IDX.teams.has(el.dataset.id)) openModal({ type: 'team', mode: 'edit', teamId: el.dataset.id });
        break;
      case 'delete-team': await actionDeleteTeam(el); break;
      case 'remove-roster': await actionRemoveRoster(el); break;

      case 'open-new-player':
        if (!requireAdmin('Unlock organizer mode to add players.')) break;
        openModal({ type: 'player', mode: 'create' }); break;
      case 'edit-player':
        if (!requireAdmin('Unlock organizer mode to edit players.')) break;
        if (IDX.players.has(el.dataset.id)) openModal({ type: 'player', mode: 'edit', playerId: el.dataset.id });
        break;
      case 'toggle-player-active': await actionTogglePlayerActive(el); break;
      case 'delete-player': await actionDeletePlayer(el); break;
      case 'clear-player-filters':
        S.playerFilter = { q: '', status: 'all', team: 'all' };
        render(); break;

      case 'toggle-availability': await actionToggleAvailability(el); break;
      case 'open-add-sub': {
        if (!requireAdmin('Unlock organizer mode to assign substitutes.')) break;
        const week = weekByNumber(Number(el.dataset.week)); const team = IDX.teams.get(el.dataset.team);
        if (week && team) openModal({ type: 'sub', weekNumber: week.weekNumber, teamId: team.id });
        break;
      }
      case 'delete-sub': await actionDeleteSub(el); break;
      case 'schedule-auto-week': await actionAutoScheduleWeek(el); break;
      case 'open-manual-match': {
        if (!requireAdmin('Unlock organizer mode to add matches.')) break;
        const week = weekByNumber(Number(el.dataset.week));
        if (week) {
          if (activeTeams().length < 2) { toast('Create at least two active teams before adding a match.', 'info'); break; }
          openModal({ type: 'manual-match', weekNumber: week.weekNumber });
        }
        break;
      }
      case 'delete-match': await actionDeleteMatch(el); break;

      case 'courtside-status':
        S.courtsideFilter = el.dataset.status || 'ready';
        render(); break;
      case 'courtside-week':
        S.courtsideWeek = el.dataset.week === 'all' ? 'all' : Number(el.dataset.week);
        render(); break;

      case 'standings-view':
        S.standingsView = el.dataset.view === 'players' ? 'players' : 'teams';
        render(); break;
      case 'standings-hide-zero':
        S.standingsHideZero = !S.standingsHideZero;
        render(); break;

      case 'game-tab': setActiveGame(Number(el.dataset.index)); break;
      case 'score-delta': adjustScore(el.dataset.side, Number(el.dataset.delta)); break;
      case 'lineup-toggle': toggleLineup(el.dataset.side, el.dataset.player); break;
      case 'suggest-lineups': suggestActiveLineups(); break;
      case 'save-draft': await submitScoring('scheduled'); break;
      case 'finalize-match': await finalizeWithConfirm(); break;
      case 'discard-local-draft': discardLocalDraft(); break;
      case 'reopen-match': await reopenCurrentMatch(); break;

      default:
        // e.g. submit-auth (native submit) — let the browser handle it.
        return false;
    }
    return true;
  }

  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.classList.contains('modal-backdrop')) { ev.preventDefault(); dismissModal(); return; }
    const el = target.closest('[data-action]');
    if (!el) return;
    if (el.disabled) return;
    if (el.dataset.action === 'modal-backdrop') return; // clicked inside the modal card
    if (el.dataset.action === 'submit-auth') return; // native form submit drives the auth handler
    ev.preventDefault();
    runAction(el, ev).catch((err) => toast(err?.message || 'Something went wrong.', 'error'));
  });

  // ── Form submits ────────────────────────────────────────────────────────────

  document.addEventListener('submit', (ev) => {
    const form = ev.target instanceof Element ? ev.target.closest('form[data-form]') : null;
    if (!form) return;
    ev.preventDefault();
    if (S.modalBusy && form.dataset.form !== 'roster-add') return;
    const kind = form.dataset.form;
    if (kind === 'auth') { submitAuthForm(form); return; }
    if (kind === 'team') { submitTeamForm(form); return; }
    if (kind === 'player') { submitPlayerForm(form); return; }
    if (kind === 'sub') { submitSubForm(form); return; }
    if (kind === 'manual-match') { submitManualMatch(form); return; }
    if (kind === 'wizard') {
      if (!S.wizard) return;
      if (S.wizard.step < 3) wizardNext();
      else submitWizard();
      return;
    }
    if (kind === 'roster-add') {
      const playerId = String(form.elements.playerId?.value || '');
      const teamId = String(form.elements.teamId?.value || '');
      if (!playerId) { toast('Choose a free agent to add.', 'info'); return; }
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      mutate(`/teams/${encodeURIComponent(teamId)}/roster`, { method: 'POST', body: { playerId } })
        .then((res) => { toast(res.message || 'Player added to the roster.'); render(); })
        .catch((err) => { if (btn) btn.disabled = false; toast(err.message || 'Could not add the player.', 'error'); });
    }
  });

  // ── Inputs & keys ───────────────────────────────────────────────────────────

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!(t instanceof Element)) return;
    if (t.id === 'player-search') { S.playerFilter.q = t.value; updatePlayersResults(); return; }
    if (t.matches('[data-wizard-field]')) handleWizardFieldChange(t);
  });

  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (!(t instanceof Element)) return;
    if (t.id === 'player-status') { S.playerFilter.status = t.value; updatePlayersResults(); return; }
    if (t.id === 'player-team') { S.playerFilter.team = t.value; updatePlayersResults(); return; }
    if (t.matches('[data-wizard-field]')) handleWizardFieldChange(t);
  });

  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (ev.key === 'Enter' && t instanceof Element && t.id === 'wizard-court-input') { ev.preventDefault(); addCourtFromInput(); return; }
    if (ev.key === 'Enter' && t instanceof Element && t.id === 'wizard-time-input') { ev.preventDefault(); addTimeFromInput(); return; }
    if (ev.key === 'Escape' && S.modal) { ev.preventDefault(); dismissModal(); }
  });

  // ── Routing, loading & polling ──────────────────────────────────────────────

  function parseHash() {
    const raw = String(location.hash || '').replace(/^#\/?/, '');
    const [pathPart, queryPart = ''] = raw.split('?');
    const segs = pathPart.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
    const query = new URLSearchParams(queryPart);
    let name = (segs[0] || 'home').toLowerCase();
    if (name === 'ready') name = 'score';
    if (!PAGE_NAMES.includes(name)) name = 'home';
    const route = { name, query, id: null };
    if (name === 'score') {
      route.id = segs[1] || '';
      if (!route.id) { route.name = 'courtside'; }
    }
    return route;
  }

  function applyRoute() {
    const next = parseHash();
    const prev = S.route;
    if (next.name !== 'setup' && S.wizard?.mode === 'setup') S.wizard = null;
    if (league() && next.name !== 'new-league' && S.wizard?.mode === 'create') S.wizard = null;
    if (league() && next.name === 'new-league' && S.admin && (!S.wizard || S.wizard.mode !== 'create')) {
      S.wizard = { mode: 'create', step: 0, draft: defaultWizardDraft() };
    }
    S.route = next;
    if (next.name === 'schedule') {
      const w = next.query.get('week');
      S.scheduleWeek = w && /^\d+$/.test(w) ? Number(w) : null;
    } else S.scheduleWeek = null;
    if (next.name !== 'score') S.scoreBanner = null;
    if (prev?.name !== 'score' && next.name !== 'score' && S.scoring) S.scoring = null;
  }

  function renderLoading() {
    const app = $('#app'); if (!app) return;
    document.title = 'Loading… · DinkLeague';
    app.innerHTML = `<div class="boot-screen"><div class="boot-inner">${brandMark(48)}${logoWord(true)}<div class="boot-bar" role="progressbar" aria-label="Loading league"><span></span></div><p>Loading your league…</p></div></div>`;
  }

  let pollTimer = null;
  let refreshing = false;

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => { silentRefresh(); }, 30000);
  }

  async function silentRefresh() {
    if (refreshing || !S.booted || !S.data || document.hidden) return;
    refreshing = true;
    try {
      const d = await api('/bootstrap', { withPin: !!S.pin });
      setData(d);
      S.admin = !!d.meta?.isAdmin && !!S.pin;
      if (!S.admin && S.pin) { S.pin = ''; ssSet('dinkleague_pin', null); }
      const ae = document.activeElement;
      const tag = ae?.tagName;
      const typing = (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && !!ae.closest('#app');
      if (!S.scoring && !S.modal && !S.wizard && !typing && !S.availBusy) render();
    } catch {
      // Keep the current view; the next poll (or the user's next action) retries.
    } finally {
      refreshing = false;
    }
  }

  async function loadLeague({ initial = false } = {}) {
    if (initial) { S.booted = false; renderLoading(); }
    try {
      const d = await fetchBootstrap();
      if (!S.admin && S.pin) { S.pin = ''; ssSet('dinkleague_pin', null); }
      S.loadError = null;
    } catch (err) {
      S.loadError = err?.message || 'Cannot reach the league server. Check your connection and try again.';
      if (!initial && S.data) { S.booted = true; toast(S.loadError, 'error'); return; }
      S.data = null;
    }
    S.booted = true;
    applyRoute();
    render();
    if (initial) window.scrollTo(0, 0);
    startPolling();
  }

  window.addEventListener('hashchange', () => {
    if (!S.booted) return;
    if (S.loadError && !S.data) { applyRoute(); render(); return; }
    if (S.modal && !S.modalBusy) dismissModal();
    applyRoute();
    render();
    window.scrollTo(0, 0);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) silentRefresh();
  });

  function init() {
    loadLeague({ initial: true }).catch(() => { /* loadLeague renders the error state */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
