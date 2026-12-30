/* CourtReserve Watcher — members page.
 *
 * Two views over the persistent history written by the watcher:
 *   - All members : every registered player seen in ANY calendar event (all hours), a running list.
 *   - Tracked hours: sessions + hours per player inside the configured tracking window
 *                    (state.attendance), filterable by year for year-end summaries.
 */
(() => {
  const page = document.getElementById('membersPage');
  if (!page) return;

  const DATA_URL = 'https://d22bq7zsasshul.cloudfront.net/courtreserve-watcher/state.json';
  const src = new URLSearchParams(location.search).get('src') || DATA_URL;
  const DATA_KEY = 'crw_data_cache'; // same key app.js writes, so either page can seed the other
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  const el = {
    content: document.getElementById('membersContent'),
    status: document.getElementById('membersStatus'),
    refresh: document.getElementById('membersRefresh'),
  };

  const state = {
    data: null,
    loading: true,
    error: '',
    cached: false,
    tab: 'members',      // 'members' | 'tracked'
    period: 'year',      // 'week' | 'month' | 'year' | 'all'
    year: null,          // 'all' or 'YYYY' (used when period is 'all')
    sort: 'name-asc',
    query: '',
  };

  function hoursLabel(minutes) {
    const h = num(minutes) / 60;
    if (!h) return '0h';
    const rounded = Math.round(h * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}h`;
  }

  function fmtDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(`${dateStr}T12:00:00`);
    if (Number.isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function etNowKey() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date());
    const o = {};
    parts.forEach((p) => { o[p.type] = p.value; });
    const hour = String(Number(o.hour) % 24).padStart(2, '0');
    return `${o.year}-${o.month}-${o.day} ${hour}:${o.minute}`;
  }

  function parseDateStr(dateStr) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function addDaysStr(dateStr, delta) {
    const d = parseDateStr(dateStr);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }

  // Current week (Mon–Sun), month or year in the club's timezone, up to today.
  function periodWindow(nowKey, period) {
    const today = String(nowKey).slice(0, 10);
    const [y, m] = today.split('-').map(Number);
    if (period === 'week') {
      const dow = (parseDateStr(today).getUTCDay() + 6) % 7; // Monday = 0
      return { from: addDaysStr(today, -dow), to: today, label: 'This week' };
    }
    if (period === 'month') {
      return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: today, label: 'This month' };
    }
    if (period === 'year') {
      return { from: `${y}-01-01`, to: today, label: 'This year' };
    }
    return { from: null, to: null, label: 'All time' };
  }

  function formatTrackedWindow(attendance) {
    const days = Array.isArray(attendance && attendance.days) ? attendance.days : [1, 2, 3, 4, 5];
    const start = Number.isFinite(Number(attendance && attendance.startAtOrAfterMinutes))
      ? Number(attendance.startAtOrAfterMinutes)
      : 19 * 60;
    const sortedDays = [...new Set(days)].sort((a, b) => a - b);
    let dayLabel = sortedDays.map((d) => DAY_NAMES[d]).filter(Boolean).join(', ');
    if (sortedDays.length > 2 && sortedDays.every((d, i) => i === 0 || d === sortedDays[i - 1] + 1)) {
      dayLabel = `${DAY_NAMES[sortedDays[0]]}–${DAY_NAMES[sortedDays[sortedDays.length - 1]]}`;
    }
    const h24 = Math.floor(start / 60);
    const m = start % 60;
    const ap = h24 >= 12 ? 'PM' : 'AM';
    const timeLabel = `${((h24 + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${ap}`;
    return `${dayLabel || 'Configured days'} · ${timeLabel}+`;
  }

  // Aggregate state.attendance (tracked-window slots) per player for a period/year.
  // Only sessions whose start time has arrived are counted (played, not just registered).
  function aggregateTracked(attendance, period = 'all', year = 'all', nowKey = etNowKey()) {
    const slots = (attendance && attendance.slots) || {};
    const players = {};
    const years = new Set();
    const window = periodWindow(nowKey, period);
    for (const [key, slot] of Object.entries(slots)) {
      if (!slot || !slot.date || !slot.time) continue;
      const yearStr = String(slot.date).slice(0, 4);
      if (yearStr) years.add(yearStr);
      const slotKey = `${slot.date} ${slot.time}`;
      if (slotKey > nowKey) continue;
      if (period === 'all') {
        if (year && year !== 'all' && yearStr !== year) continue;
      } else if (window.from && (slot.date < window.from || slot.date > window.to)) {
        continue;
      }
      for (const [name, p] of Object.entries(slot.people || {})) {
        if (!name || !p) continue;
        const rec = players[name] || (players[name] = {
          name, id: null, sessions: 0, minutes: 0, lastDate: '', events: [],
        });
        if (p.id && !rec.id) rec.id = String(p.id);
        if (!rec.lastDate || slot.date > rec.lastDate) rec.lastDate = slot.date;
        for (const ev of p.events || []) {
          if (ev && !rec.events.includes(ev)) rec.events.push(ev);
        }
        rec.sessions += 1;
        rec.minutes += num(p.minutes);
      }
    }
    return {
      players,
      years: [...years].sort((a, b) => b.localeCompare(a)),
      nowKey,
      currentYear: String(nowKey).slice(0, 4),
    };
  }

  // Upcoming occurrences are already folded into the watcher's tallies; collect them so the UI
  // can subtract anything scheduled after `nowKey` (no future sessions/hours in played stats).
  function futureAttendance(members, nowKey) {
    const byName = {};
    for (const occ of Object.values((members && members.occurrences) || {})) {
      if (!occ || !occ.date) continue;
      const occKey = `${occ.date} ${occ.time || '23:59'}`;
      if (occKey <= nowKey) continue;
      const durationMin = Number(occ.durationMin) > 0 ? Number(occ.durationMin) : 120;
      for (const name of occ.people || []) {
        if (!name) continue;
        const rec = byName[name] || (byName[name] = { sessions: 0, minutes: 0, occurrences: [] });
        rec.sessions += 1;
        rec.minutes += durationMin;
        rec.occurrences.push({ date: occ.date, durationMin });
      }
    }
    return byName;
  }

  function formatHour(hour) {
    const h = Number(hour);
    if (!Number.isFinite(h)) return '';
    const ap = h >= 12 ? 'PM' : 'AM';
    return `${((h + 11) % 12) + 1} ${ap}`;
  }

  function weekStartStr(dateStr) {
    const dow = (parseDateStr(dateStr).getUTCDay() + 6) % 7; // Monday = 0
    return addDaysStr(dateStr, -dow);
  }

  function shortDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(`${dateStr}T12:00:00`);
    if (Number.isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function weekRangeLabel(start) {
    return `${shortDate(start)} – ${shortDate(addDaysStr(start, 6))}`;
  }

  // Most popular weekdays (all recorded events) and start hours (tracked slots) for the period,
  // plus the top day/hour for each individual week. Future occurrences are excluded.
  function popularTimes(data, period, nowKey) {
    const members = (data && data.members) || {};
    const attendance = (data && data.attendance) || {};
    const window = periodWindow(nowKey, period);
    const today = String(nowKey).slice(0, 10);
    const inScope = (date) => !!date && date <= today
      && (!window.from || (date >= window.from && date <= window.to));

    const future = futureAttendance(members, nowKey);
    const futureByDate = {};
    for (const rec of Object.values(future)) {
      for (const occ of rec.occurrences) {
        futureByDate[occ.date] = (futureByDate[occ.date] || 0) + 1;
      }
    }
    const rawByDate = {};
    for (const m of Object.values(members.list || {})) {
      for (const [date, bucket] of Object.entries((m && m.days) || {})) {
        if (!date || date > today) continue;
        const s = Array.isArray(bucket) ? bucket[0] : (bucket && bucket.sessions);
        rawByDate[date] = (rawByDate[date] || 0) + num(s);
      }
    }
    const dayCounts = {};
    for (const [date, raw] of Object.entries(rawByDate)) {
      const sessions = Math.max(0, raw - (futureByDate[date] || 0));
      if (sessions > 0 && inScope(date)) dayCounts[date] = sessions;
    }

    const hourCounts = {};
    const weeks = {};
    const ensureWeek = (start) => weeks[start] || (weeks[start] = { days: {}, hours: {} });
    for (const [date, sessions] of Object.entries(dayCounts)) {
      const week = ensureWeek(weekStartStr(date));
      week.days[date] = (week.days[date] || 0) + sessions;
    }
    for (const [key, slot] of Object.entries(attendance.slots || {})) {
      if (!slot || !slot.date || !slot.time) continue;
      const slotKey = `${slot.date} ${slot.time}`;
      if (slotKey > nowKey || !inScope(slot.date)) continue;
      const players = Object.keys(slot.people || {}).length;
      if (!players) continue;
      const hour = String(slot.time).split(':')[0].padStart(2, '0');
      hourCounts[hour] = (hourCounts[hour] || 0) + players;
      const week = ensureWeek(weekStartStr(slot.date));
      week.hours[hour] = (week.hours[hour] || 0) + players;
    }

    const dayOrder = [1, 2, 3, 4, 5, 6, 0]; // Mon → Sun
    const weekdayCounts = {};
    for (const d of dayOrder) weekdayCounts[d] = 0;
    for (const [date, sessions] of Object.entries(dayCounts)) {
      const dow = parseDateStr(date).getUTCDay();
      weekdayCounts[dow] = (weekdayCounts[dow] || 0) + sessions;
    }
    const dayRows = dayOrder.map((d) => ({ label: DAY_NAMES[d], count: weekdayCounts[d] }));
    const hourRows = Object.keys(hourCounts)
      .map((h) => ({ hour: Number(h), label: formatHour(h), count: hourCounts[h] }))
      .sort((a, b) => a.hour - b.hour);

    const topOf = (rows, key) => {
      let best = null;
      let bestIndex = -1;
      rows.forEach((row, i) => {
        if (!best || row[key] > best[key]) { best = row; bestIndex = i; }
      });
      return { best: best && best[key] > 0 ? best : null, index: bestIndex };
    };
    const topDay = topOf(dayRows, 'count');
    const topHour = topOf(hourRows, 'count');

    const weekRows = Object.keys(weeks).sort().reverse().map((start) => {
      const week = weeks[start];
      const dRows = Object.entries(week.days)
        .map(([date, count]) => ({ label: DAY_NAMES[parseDateStr(date).getUTCDay()], count }));
      const hRows = Object.entries(week.hours)
        .map(([hour, count]) => ({ hour: Number(hour), label: formatHour(hour), count }));
      const wd = topOf(dRows, 'count').best;
      const wh = topOf(hRows, 'count').best;
      return {
        start,
        label: weekRangeLabel(start),
        topDay: wd,
        topHour: wh,
      };
    });

    return {
      scopeLabel: window.label,
      dayRows,
      hourRows,
      topDayIndex: topDay.index,
      topHourIndex: topHour.index,
      weeks: weekRows,
    };
  }

  function renderPopularSection(data, period) {
    const nowKey = etNowKey();
    const pop = popularTimes(data, period, nowKey);
    const hasDays = pop.dayRows.some((r) => r.count > 0);
    const hasHours = pop.hourRows.length > 0;
    if (!hasDays && !hasHours) return '';
    const maxDay = Math.max(1, ...pop.dayRows.map((r) => r.count));
    const maxHour = Math.max(1, ...pop.hourRows.map((r) => r.count));
    const barPct = (count, max) => {
      if (!count) return 0;
      return Math.max(4, Math.round((count / max) * 100));
    };
    const dayRows = pop.dayRows.map((r, i) => `
      <div class="popular-row${i === pop.topDayIndex ? ' top' : ''}">
        <span class="popular-label">${esc(r.label)}</span>
        <span class="popular-track"><span class="popular-fill" style="width:${barPct(r.count, maxDay)}%"></span></span>
        <span class="popular-value">${r.count}</span>
      </div>`).join('');
    const hourRows = pop.hourRows.map((r, i) => `
      <div class="popular-row${i === pop.topHourIndex ? ' top' : ''}">
        <span class="popular-label">${esc(r.label)}</span>
        <span class="popular-track"><span class="popular-fill" style="width:${barPct(r.count, maxHour)}%"></span></span>
        <span class="popular-value">${r.count}</span>
      </div>`).join('');
    const topDay = pop.topDayIndex >= 0 && pop.dayRows[pop.topDayIndex].count > 0
      ? pop.dayRows[pop.topDayIndex] : null;
    const topHour = pop.topHourIndex >= 0 && pop.hourRows[pop.topHourIndex].count > 0
      ? pop.hourRows[pop.topHourIndex] : null;
    const weekRows = pop.weeks.map((w) => `
      <div class="popular-week-row">
        <span class="popular-week-label">${esc(w.label)}</span>
        <span class="popular-week-cell"><small>Top day</small><b>${w.topDay ? `${esc(w.topDay.label)} · ${w.topDay.count}` : '—'}</b></span>
        <span class="popular-week-cell"><small>Top hour</small><b>${w.topHour ? `${esc(w.topHour.label)} · ${w.topHour.count}` : '—'}</b></span>
      </div>`).join('');
    const activeRows = memberRows(data && data.members, {}, period, nowKey)
      .filter((r) => r.sessions > 0)
      .sort((a, b) => b.sessions - a.sessions || b.minutes - a.minutes || a.name.localeCompare(b.name))
      .slice(0, 5);
    const activeHtml = activeRows.length ? `<div class="popular-active">
      <div class="popular-block-head">
        <span class="popular-block-title">Most active players</span>
        <span class="popular-note">By sessions · ${esc(pop.scopeLabel.toLowerCase())}</span>
      </div>
      <div class="popular-active-list">
        ${activeRows.map((r, i) => `<div class="popular-active-row">
          <span class="popular-rank">${i + 1}</span>
          <span class="popular-active-name">${esc(r.name)}</span>
          <span class="popular-active-stat"><b>${r.sessions}</b> sess · <b>${esc(hoursLabel(r.minutes))}</b></span>
        </div>`).join('')}
      </div>
    </div>` : '';
    return `<section class="popular-card" aria-label="Most popular days and hours">
      <div class="popular-head">
        <div class="popular-title"><span class="material-symbols-outlined">insights</span>Most popular times</div>
        <span class="popular-scope">${esc(pop.scopeLabel)}</span>
      </div>
      <div class="popular-grid">
        <div class="popular-block">
          <div class="popular-block-head">
            <span class="popular-block-title">Popular days</span>
            ${topDay ? `<span class="popular-top">${esc(topDay.label)} · ${topDay.count}</span>` : ''}
          </div>
          ${hasDays ? `<div class="popular-bars">${dayRows}</div>
            <p class="popular-note">All events · sessions · ${esc(pop.scopeLabel.toLowerCase())}</p>`
            : '<p class="popular-empty">No recorded events in this period.</p>'}
        </div>
        <div class="popular-block">
          <div class="popular-block-head">
            <span class="popular-block-title">Popular hours</span>
            ${topHour ? `<span class="popular-top">${esc(topHour.label)} · ${topHour.count}</span>` : ''}
          </div>
          ${hasHours ? `<div class="popular-bars">${hourRows}</div>
            <p class="popular-note">Tracked slots · players · ${esc(pop.scopeLabel.toLowerCase())}</p>`
            : '<p class="popular-empty">No tracked slot attendance yet.</p>'}
        </div>
      </div>
      ${activeHtml}
      ${weekRows ? `<div class="popular-weeks">
        <div class="popular-block-head">
          <span class="popular-block-title">Week by week</span>
          <span class="popular-note">Most popular each week</span>
        </div>
        <div class="popular-weeks-list">${weekRows}</div>
      </div>` : ''}
    </section>`;
  }

  function memberRows(members, trackedAll, period, nowKey) {
    const list = (members && members.list) || {};
    const window = periodWindow(nowKey, period);
    const today = String(nowKey).slice(0, 10);
    const future = futureAttendance(members, nowKey);
    return Object.entries(list).map(([key, m]) => {
      const name = (m && m.name) || key;
      const tracked = trackedAll[name];
      const fut = future[key] || (name !== key && future[name]) || { sessions: 0, minutes: 0, occurrences: [] };
      const futureByDate = {};
      for (const occ of fut.occurrences) {
        const b = futureByDate[occ.date] || (futureByDate[occ.date] = { sessions: 0, minutes: 0 });
        b.sessions += 1;
        b.minutes += occ.durationMin;
      }
      const allSessions = Math.max(0, num(m && m.sessions) - fut.sessions);
      const allMinutes = Math.max(0, num(m && m.minutes) - fut.minutes);
      let sessions = 0;
      let minutes = 0;
      let periodLast = '';
      let maxPlayedDay = '';
      for (const [date, bucket] of Object.entries((m && m.days) || {})) {
        if (!date || date > today) continue;
        const s = Array.isArray(bucket) ? bucket[0] : (bucket && bucket.sessions);
        const min = Array.isArray(bucket) ? bucket[1] : (bucket && bucket.minutes);
        const sub = futureByDate[date];
        const playedSessions = Math.max(0, num(s) - (sub ? sub.sessions : 0));
        const playedMinutes = Math.max(0, num(min) - (sub ? sub.minutes : 0));
        const played = playedSessions > 0 || playedMinutes > 0;
        if (played && (!maxPlayedDay || date > maxPlayedDay)) maxPlayedDay = date;
        if (period === 'all') continue;
        if (window.from && (date < window.from || date > window.to)) continue;
        sessions += playedSessions;
        minutes += playedMinutes;
        if (played && (!periodLast || date > periodLast)) periodLast = date;
      }
      if (period === 'all') {
        sessions = allSessions;
        minutes = allMinutes;
      }
      // The stored lastDate may point at an upcoming registration; prefer the net played day.
      let playedLast = maxPlayedDay;
      if (!playedLast && m && m.lastDate && m.lastDate < today) playedLast = m.lastDate;
      const lastDate = (period !== 'all' && periodLast) ? periodLast : playedLast;
      const storedLast = (m && m.lastDate) || '';
      const lastEvent = lastDate && storedLast === lastDate && storedLast <= today
        ? ((m && m.lastEvent) || '')
        : '';
      return {
        name,
        id: m && m.id ? String(m.id) : '',
        sessions,
        minutes,
        allSessions,
        allMinutes,
        firstDate: (m && m.firstDate) || '',
        lastDate,
        lastEvent,
        guest: !!(m && m.guest) || /\(G\)$/.test(name),
        trackedSessions: tracked ? tracked.sessions : 0,
        trackedMinutes: tracked ? tracked.minutes : 0,
      };
    }).filter((r) => r.name);
  }

  function trackedRows(agg, memberById) {
    return Object.values(agg.players).map((p) => ({
      name: p.name,
      id: p.id || (memberById && memberById[p.name]) || '',
      sessions: p.sessions,
      minutes: p.minutes,
      lastDate: p.lastDate,
      events: p.events,
    })).filter((r) => r.sessions > 0);
  }

  function sortRows(rows, sort) {
    const byName = (a, b) => a.name.localeCompare(b.name);
    const copy = [...rows];
    switch (sort) {
      case 'sessions-desc':
        return copy.sort((a, b) => b.sessions - a.sessions || b.minutes - a.minutes || byName(a, b));
      case 'hours-desc':
        return copy.sort((a, b) => b.minutes - a.minutes || b.sessions - a.sessions || byName(a, b));
      case 'recent-desc':
        return copy.sort((a, b) => String(b.lastDate).localeCompare(String(a.lastDate)) || byName(a, b));
      case 'name-desc':
        return copy.sort((a, b) => byName(b, a));
      default:
        return copy.sort(byName);
    }
  }

  function matchesQuery(row, query) {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    if (row.name.toLowerCase().includes(q)) return true;
    if (row.id && row.id.toLowerCase().includes(q)) return true;
    return false;
  }

  function statsHtml(cards) {
    return `<div class="member-stats-grid">${cards.map((c) => `
      <div class="member-summary-card">
        <span class="member-summary-value">${esc(c.value)}</span>
        <span class="member-summary-label">${esc(c.label)}</span>
        ${c.sub ? `<span class="member-summary-sub">${esc(c.sub)}</span>` : ''}
      </div>`).join('')}</div>`;
  }

  function metaLine(parts) {
    return parts.filter(Boolean).map(esc).join(' · ');
  }

  function memberRowHtml(r) {
    const initials = r.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    const metaParts = [
      r.id ? `ID ${r.id}` : '',
      r.lastDate ? `Last ${fmtDate(r.lastDate)}` : '',
      r.trackedSessions ? `Evening: ${r.trackedSessions} sess · ${hoursLabel(r.trackedMinutes)}` : '',
    ];
    if (state.period !== 'all' && (r.allSessions || r.allMinutes)) {
      metaParts.push(`All-time: ${r.allSessions} sess · ${hoursLabel(r.allMinutes)}`);
    }
    const meta = metaLine(metaParts);
    const eventText = r.lastEvent ? `<span class="member-event" title="${esc(r.lastEvent)}">${esc(r.lastEvent)}</span>` : '';
    return `<div class="member-row">
      <div class="member-main">
        <span class="member-avatar">${esc(initials || '?')}</span>
        <div class="member-text">
          <div class="member-name">${esc(r.name)}${r.guest ? ' <span class="member-badge guest">Guest</span>' : ''}</div>
          ${meta ? `<div class="member-meta">${esc(meta)}</div>` : ''}
          ${eventText}
        </div>
      </div>
      <div class="member-stats">
        <div class="member-stat"><b>${r.sessions}</b><span>sessions</span></div>
        <div class="member-stat"><b>${hoursLabel(r.minutes)}</b><span>hours</span></div>
      </div>
    </div>`;
  }

  function trackedRowHtml(r) {
    const initials = r.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    const meta = metaLine([
      r.id ? `ID ${r.id}` : '',
      r.lastDate ? `Last ${fmtDate(r.lastDate)}` : '',
    ]);
    const events = (r.events || []).join(' / ');
    const eventText = events
      ? `<span class="member-event" title="${esc(events)}">${esc(events)}</span>`
      : '';
    return `<div class="member-row">
      <div class="member-main">
        <span class="member-avatar">${esc(initials || '?')}</span>
        <div class="member-text">
          <div class="member-name">${esc(r.name)}</div>
          ${meta ? `<div class="member-meta">${esc(meta)}</div>` : ''}
          ${eventText}
        </div>
      </div>
      <div class="member-stats">
        <div class="member-stat"><b>${r.sessions}</b><span>sessions</span></div>
        <div class="member-stat"><b>${hoursLabel(r.minutes)}</b><span>hours</span></div>
      </div>
    </div>`;
  }

  // Rows for the active tab, before search/sort are applied to the list.
  function activeRows() {
    const d = state.data || {};
    const nowKey = etNowKey();
    const agg = aggregateTracked(d.attendance, state.period, state.year, nowKey);
    const memberById = {};
    for (const m of Object.values((d.members && d.members.list) || {})) {
      if (m && m.name && m.id) memberById[m.name] = String(m.id);
    }
    if (state.tab === 'tracked') {
      return { agg, rows: trackedRows(agg, memberById) };
    }
    const trackedAgg = aggregateTracked(d.attendance, 'all', 'all', nowKey);
    const trackedAll = {};
    for (const [name, p] of Object.entries(trackedAgg.players)) {
      trackedAll[name] = { sessions: p.sessions, minutes: p.minutes };
    }
    return { agg: trackedAgg, rows: memberRows(d.members, trackedAll, state.period, nowKey) };
  }

  function listHtml() {
    const d = state.data || {};
    const { rows } = activeRows();
    const filtered = sortRows(rows.filter((r) => matchesQuery(r, state.query)), state.sort);
    if (!filtered.length) {
      if (state.query.trim()) {
        return `<div class="member-empty">
          <span class="material-symbols-outlined">search_off</span>
          <p>No players match “${esc(state.query.trim())}”.</p>
        </div>`;
      }
      if (state.tab === 'tracked' && !(d.attendance && d.attendance.slots && Object.keys(d.attendance.slots).length)) {
        return `<div class="member-empty">
          <span class="material-symbols-outlined">schedule</span>
          <p>No tracked attendance history yet. The next watcher run will start building it.</p>
        </div>`;
      }
      if (state.tab === 'members' && !(d.members && d.members.list && Object.keys(d.members.list).length)) {
        return `<div class="member-empty">
          <span class="material-symbols-outlined">groups</span>
          <p>The member list will appear after the next watcher run.</p>
        </div>`;
      }
      const periodLabel = periodWindow(etNowKey(), state.period).label;
      return `<div class="member-empty">
        <span class="material-symbols-outlined">event_busy</span>
        <p>${state.tab === 'tracked'
          ? `No tracked sessions played ${esc(periodLabel.toLowerCase())}${state.period === 'all' && state.year !== 'all' ? ` in ${esc(state.year)}` : ''} yet.`
          : `No sessions or hours recorded ${esc(periodLabel.toLowerCase())}.`}</p>
      </div>`;
    }
    const rowHtml = state.tab === 'tracked' ? trackedRowHtml : memberRowHtml;
    return filtered.map(rowHtml).join('');
  }

  function countLabel() {
    const { rows } = activeRows();
    const filtered = rows.filter((r) => matchesQuery(r, state.query)).length;
    const total = rows.length;
    if (state.query.trim() || filtered !== total) {
      return `Showing ${filtered} of ${total} player${total === 1 ? '' : 's'}`;
    }
    return `${total} player${total === 1 ? '' : 's'}`;
  }

  function updateList() {
    const list = document.getElementById('membersList');
    const count = document.getElementById('membersCount');
    if (list) list.innerHTML = listHtml();
    if (count) count.textContent = countLabel();
  }

  function renderMembersTab(popularHtml) {
    const d = state.data || {};
    const nowKey = etNowKey();
    const { rows } = activeRows();
    const periodLabel = periodWindow(nowKey, state.period).label;
    const members = rows.filter((r) => !r.guest);
    const guests = rows.length - members.length;
    const active = rows.filter((r) => r.sessions > 0).length;
    const sessions = rows.reduce((n, r) => n + r.sessions, 0);
    const minutes = rows.reduce((n, r) => n + r.minutes, 0);
    const emptyPeriod = state.period !== 'all' && rows.some((r) => r.allSessions > 0) && !sessions;
    return `
      ${statsHtml([
        { value: String(members.length), label: 'Members', sub: guests ? `+${guests} guest${guests === 1 ? '' : 's'}` : 'All events' },
        { value: String(active), label: 'Active players', sub: periodLabel },
        { value: String(sessions), label: 'Sessions', sub: `${periodLabel} · all hours` },
        { value: hoursLabel(minutes), label: 'Hours', sub: `${periodLabel} · all hours` },
      ])}
      ${popularHtml}
      <p class="members-subtitle">
        <span class="material-symbols-outlined">groups</span>
        Every registered player seen in any CourtReserve event, all hours. ${esc(periodLabel)} sessions and hours include events that have started.
        ${emptyPeriod ? ' Period totals start building from the next watcher run.' : ''}
      </p>
      <div class="member-list-header">
        <span id="membersCount" class="member-count">${esc(countLabel())}</span>
      </div>
      <div id="membersList" class="member-list">${listHtml()}</div>`;
  }

  function renderTrackedTab(popularHtml) {
    const nowKey = etNowKey();
    const d = state.data || {};
    const agg = aggregateTracked(d.attendance, state.period, state.year, nowKey);
    const rows = trackedRows(agg, {});
    const sessions = rows.reduce((n, r) => n + r.sessions, 0);
    const minutes = rows.reduce((n, r) => n + r.minutes, 0);
    const avg = rows.length ? minutes / rows.length / 60 : 0;
    const avgLabel = avg ? `${Math.round(avg * 10) / 10}h` : '0h';
    const years = agg.years.length ? agg.years : [agg.currentYear];
    const periodLabel = periodWindow(nowKey, state.period).label;
    const scopeLabel = state.period === 'all'
      ? (state.year === 'all' ? 'All years' : state.year)
      : periodLabel;
    return `
      ${statsHtml([
        { value: String(rows.length), label: 'Players', sub: scopeLabel },
        { value: String(sessions), label: 'Sessions', sub: 'Played' },
        { value: hoursLabel(minutes), label: 'Hours', sub: 'Played' },
        { value: avgLabel, label: 'Avg / player', sub: 'Hours' },
      ])}
      ${popularHtml}
      <p class="members-subtitle">
        <span class="material-symbols-outlined">schedule</span>
        Only the defined tracking window (${esc(formatTrackedWindow(state.data && state.data.attendance))}).
        Waitlist entries are excluded; hours use each event's scheduled length. Sessions count once they have started.
      </p>
      ${state.period === 'all' ? `<div class="member-controls-row">
        <label class="member-select-wrap">
          <span>Year</span>
          <select id="membersYear" class="member-select">
            ${years.map((y) => `<option value="${esc(y)}" ${state.year === y ? 'selected' : ''}>${esc(y)}</option>`).join('')}
            <option value="all" ${state.year === 'all' ? 'selected' : ''}>All years</option>
          </select>
        </label>
      </div>` : ''}
      <div class="member-list-header">
        <span id="membersCount" class="member-count">${esc(countLabel())}</span>
      </div>
      <div id="membersList" class="member-list">${listHtml()}</div>`;
  }

  function render() {
    updateStatus();
    if (!el.content) return;
    if (state.loading && !state.data) {
      el.content.innerHTML = `<div class="checkin-loading">
        <span class="material-symbols-outlined">progress_activity</span>
        Loading members…
      </div>`;
      return;
    }
    if (state.error && !state.data) {
      el.content.innerHTML = `<div class="err">Failed to load members: ${esc(state.error)}. Use the refresh button to try again.</div>`;
      return;
    }

    const d = state.data || {};
    const nowKey = etNowKey();
    const probe = aggregateTracked(d.attendance, 'all', 'all', nowKey);
    const years = probe.years.length ? probe.years : [probe.currentYear];
    if (state.year == null || (state.year !== 'all' && !years.includes(state.year))) {
      state.year = years.includes(probe.currentYear) ? probe.currentYear : (years[0] || 'all');
    }
    const offline = state.cached
      ? '<p class="checkin-note checkin-offline"><span class="material-symbols-outlined">cloud_off</span> Offline — showing your last saved data.</p>'
      : '';
    const sortOptions = [
      ['name-asc', 'Name A–Z'],
      ['name-desc', 'Name Z–A'],
      ['sessions-desc', 'Most sessions'],
      ['hours-desc', 'Most hours'],
      ['recent-desc', 'Most recent'],
    ].map(([v, label]) => `<option value="${v}" ${state.sort === v ? 'selected' : ''}>${label}</option>`).join('');
    const periodOptions = [
      ['week', 'This week'],
      ['month', 'This month'],
      ['year', 'This year'],
      ['all', 'All time'],
    ].map(([v, label]) => `<option value="${v}" ${state.period === v ? 'selected' : ''}>${label}</option>`).join('');

    const popularHtml = renderPopularSection(d, state.period);
    el.content.innerHTML = `${offline}
      <div class="members-toolbar">
        <div class="members-tabs" role="tablist" aria-label="Member views">
          <button type="button" class="members-tab ${state.tab === 'members' ? 'active' : ''}" data-tab="members" role="tab" aria-selected="${state.tab === 'members'}">
            <span class="material-symbols-outlined">groups</span> All members
          </button>
          <button type="button" class="members-tab ${state.tab === 'tracked' ? 'active' : ''}" data-tab="tracked" role="tab" aria-selected="${state.tab === 'tracked'}">
            <span class="material-symbols-outlined">query_stats</span> Tracked hours
          </button>
        </div>
      </div>
      <div class="members-filters">
        <label class="member-search-wrap">
          <span class="material-symbols-outlined">search</span>
          <input id="membersSearch" class="member-search" type="search" placeholder="Search name or member ID…" value="${esc(state.query)}" autocomplete="off">
        </label>
        <label class="member-select-wrap">
          <span>Period</span>
          <select id="membersPeriod" class="member-select">${periodOptions}</select>
        </label>
        <label class="member-select-wrap">
          <span>Sort</span>
          <select id="membersSort" class="member-select">${sortOptions}</select>
        </label>
      </div>
      ${state.tab === 'members' ? renderMembersTab(popularHtml) : renderTrackedTab(popularHtml)}`;
  }

  // Keep the last good payload so the page still renders with no connection.
  let lastCachedUpdated = null;
  function saveDataCache(d) {
    const updated = d && (d.updated || d.lastRun || d.uploadedAt);
    if (updated && updated === lastCachedUpdated) return;
    try {
      localStorage.setItem(DATA_KEY, JSON.stringify({ ts: Date.now(), data: d }));
      lastCachedUpdated = updated;
    } catch { /* private mode */ }
  }
  function readDataCache() {
    try {
      const parsed = JSON.parse(localStorage.getItem(DATA_KEY) || 'null');
      return parsed && parsed.data ? parsed : null;
    } catch { return null; }
  }

  function updateStatus() {
    if (!el.status) return;
    const ts = state.data && (state.data.updated || state.data.lastRun || state.data.uploadedAt);
    const time = ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (state.cached) {
      el.status.innerHTML = `<span class="material-symbols-outlined" style="font-size:12px">cloud_off</span> Offline — cached${time ? ` from ${time}` : ''}`;
      return;
    }
    el.status.innerHTML = ts
      ? `<span class="material-symbols-outlined" style="font-size:12px">check_circle</span> Updated ${time}`
      : '';
  }

  async function load() {
    el.refresh?.classList.add('spinning');
    state.loading = true;
    if (!state.data) state.error = '';
    try {
      const r = await fetch(`${src}${src.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state.data = await r.json();
      state.error = '';
      state.cached = false;
      saveDataCache(state.data);
      updateStatus();
    } catch (e) {
      if (state.data) {
        state.cached = true;
      } else {
        const saved = readDataCache();
        if (saved) {
          state.data = saved.data;
          state.cached = true;
          state.error = '';
        } else {
          state.error = (e && e.message) || 'request failed';
        }
      }
    } finally {
      state.loading = false;
      el.refresh?.classList.remove('spinning');
      render();
    }
  }

  // Event delegation: controls are re-rendered, so listeners live on the page container.
  page.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    haptic();
    state.tab = tab.dataset.tab === 'tracked' ? 'tracked' : 'members';
    state.query = '';
    render();
  });
  page.addEventListener('input', (event) => {
    if (event.target && event.target.id === 'membersSearch') {
      state.query = event.target.value;
      updateList();
    }
  });
  page.addEventListener('change', (event) => {
    const target = event.target;
    if (!target) return;
    if (target.id === 'membersPeriod') {
      state.period = target.value;
      render();
    } else if (target.id === 'membersYear') {
      state.year = target.value;
      render();
    } else if (target.id === 'membersSort') {
      state.sort = target.value;
      updateList();
    }
  });

  el.refresh?.addEventListener('click', () => {
    haptic();
    load();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(load, 60000);
  render();
  load();
})();
