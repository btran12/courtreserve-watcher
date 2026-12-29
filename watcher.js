// watcher.js
const fetch = require('node-fetch');

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CONFIG = {
  orgId: '17397',
  days: [1, 2, 3, 4, 5], // Mon-Fri
  startAtOrAfterMinutes: 19 * 60, // 7:00 PM
  weeksAhead: 4,
  maxLogEntries: 3000,
  concurrency: 3,
  stateUrl: 'https://d22bq7zsasshul.cloudfront.net/courtreserve-watcher/state.json',
  upload: { 
    url: 'YOUR_LAMBDA_URL', 
    token: 'YOUR_UPLOAD_TOKEN',
    maxLog: 500 
  }
};

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

function parseMsDate(v) {
  const m = /\/Date\((-?\d+)\)\//.exec(v || '');
  return m ? new Date(Number(m[1])) : null;
}

function zonedParts(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(date);
  const o = {};
  parts.forEach((p) => { o[p.type] = p.value; });
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
  const hour = Number(o.hour) % 24;
  return {
    dow, hour, minute: Number(o.minute),
    minutes: hour * 60 + Number(o.minute),
    dateStr: `${o.year}-${o.month}-${o.day}`,
    timeStr: `${String(hour).padStart(2, '0')}:${o.minute}`,
  };
}

function fmtTime(timeStr) {
  const [h, m] = timeStr.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${ap}`;
}

function slotLabel(slot) {
  const d = new Date(`${slot.date}T12:00:00`);
  const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day} ${fmtTime(slot.time)}`;
}

function buildSlots(events, now) {
  const seen = new Set();
  const slots = new Map();
  for (const ev of events) {
    if (seen.has(ev.ReservationId)) continue;
    seen.add(ev.ReservationId);
    const start = parseMsDate(ev.Start);
    const end = parseMsDate(ev.End);
    if (!start || ev.IsLeague || ev.TournamentId) continue;
    if (end && end < now) continue;
    const p = zonedParts(start, ev.TimeZone || 'America/New_York');
    // Track the evening: an event that starts at/after 7:00 PM, or one still running at
    // 7:00 PM (e.g. 6–8 PM). Real instants keep this correct across midnight.
    const eveningStart = new Date(start.getTime() + (CONFIG.startAtOrAfterMinutes - p.minutes) * 60000);
    const startsInEvening = start >= eveningStart;
    const runsThroughEvening = !!end && end > eveningStart;
    if (!CONFIG.days.includes(p.dow) || !(startsInEvening || runsThroughEvening)) continue;
    const key = `${p.dateStr} ${p.timeStr}`;
    if (!slots.has(key)) slots.set(key, { key, date: p.dateStr, time: p.timeStr, events: [] });
    slots.get(key).events.push({
      number: ev.Number,
      name: clean(ev.EventName || ev.Title),
      signed: ev.SignedMembers || 0,
      wait: ev.WaitListCount || 0,
      capacity: ev.Capacity || ev.MaxMembers || ev.MaxParticipants || ev.MaxMembersOnEvent || ev.TotalSpots || ev.MaxCapacity || null,
      spotsRemaining: ev.SpotsRemaining ?? ev.AvailableSpots ?? ev.OpenSpots ?? ev.SpotsAvailable ?? null,
      durationMin: start && end ? Math.round((end - start) / 60000) : null,
    });
  }
  return [...slots.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function parseEventOccurrences(events) {
  const seen = new Set();
  const occurrences = [];
  for (const ev of events) {
    if (seen.has(ev.ReservationId)) continue;
    seen.add(ev.ReservationId);
    const start = parseMsDate(ev.Start);
    const end = parseMsDate(ev.End);
    if (!start) continue;
    const p = zonedParts(start, ev.TimeZone || 'America/New_York');
    occurrences.push({
      isLeague: !!ev.IsLeague,
      tournamentId: ev.TournamentId || null,
      date: p.dateStr,
      time: p.timeStr,
      dow: p.dow,
      minutes: p.minutes,
      startMs: start.getTime(),
      endMs: end ? end.getTime() : null,
      number: ev.Number,
      name: clean(ev.EventName || ev.Title),
      signed: ev.SignedMembers || 0,
      wait: ev.WaitListCount || 0,
      capacity: ev.Capacity || ev.MaxMembers || ev.MaxParticipants || ev.MaxMembersOnEvent || ev.TotalSpots || ev.MaxCapacity || null,
      spotsRemaining: ev.SpotsRemaining ?? ev.AvailableSpots ?? ev.OpenSpots ?? ev.SpotsAvailable ?? null,
      durationMin: end ? Math.round((end - start) / 60000) : null,
    });
  }
  return occurrences;
}

function mergePeople(perEvent) {
  const people = {};
  for (const { eventName, reg, wait } of perEvent) {
    // Entries are {name, id} once participants come from the portal JSON, but old
    // snapshots (and the HTML fallback) may still hold plain name strings.
    const add = (entry, status) => {
      const name = typeof entry === 'string' ? entry : entry && entry.name;
      const id = typeof entry === 'string' ? null : (entry && entry.id) || null;
      if (!name) return;
      const p = people[name] || (people[name] = { status, ev: [] });
      if (status === 'reg') p.status = 'reg';
      if (id && !p.id) p.id = String(id);
      if (!p.ev.includes(eventName)) p.ev.push(eventName);
    };
    reg.forEach((n) => add(n, 'reg'));
    wait.forEach((n) => add(n, 'wait'));
  }
  return people;
}

// Roster arrays in a snapshot stay plain names so existing viewers keep working;
// the OrganizationMemberId lives next to each person in `people`.
function namesOf(list) {
  return (list || []).map((x) => (typeof x === 'string' ? x : x && x.name)).filter(Boolean);
}

// Carry a single event's roster over from the previous snapshot when its detail
// lookup fails (for example "League Practice Session" events return NotFound from
// ApiDetails). This keeps member ids and avoids logging fake "left" changes, while
// still letting the other events in the same time slot refresh normally.
function previousEventParticipants(prevSlot, eventName) {
  const reg = [];
  const wait = [];
  for (const [name, person] of Object.entries((prevSlot && prevSlot.people) || {})) {
    if (!person || !(person.ev || []).includes(eventName)) continue;
    const entry = person.id ? { name, id: person.id } : { name };
    (person.status === 'wait' ? wait : reg).push(entry);
  }
  return { reg, wait };
}

function diffSlot(oldPeople, newPeople) {
  const changes = [];
  const names = new Set([...Object.keys(oldPeople), ...Object.keys(newPeople)]);
  for (const name of [...names].sort()) {
    const o = oldPeople[name];
    const n = newPeople[name];
    const ev = (n || o).ev.join(' / ');
    if (!o && n) changes.push({ type: n.status === 'reg' ? 'joined' : 'waitlist-joined', name, ev });
    else if (o && !n) changes.push({ type: o.status === 'reg' ? 'left' : 'waitlist-left', name, ev });
    else if (o.status === 'wait' && n.status === 'reg') changes.push({ type: 'promoted', name, ev });
    else if (o.status === 'reg' && n.status === 'wait') changes.push({ type: 'demoted', name, ev });
  }
  return changes;
}

// ── Persistent member history ────────────────────────────────────────────────
// Kept alongside the pruned snapshots so year-end attendance and the complete club roster
// survive snapshot retention. See aws/index.mjs for the schema.
const DEFAULT_EVENT_MINUTES = 120;

function isGuestName(name) {
  return /\(G\)$/.test(String(name || '').trim());
}

function occurrenceKey(occ) {
  return `${occ.date} ${occ.time} ${occ.number || occ.name}`;
}

function localDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function rosterNames(list) {
  const out = [];
  const seen = new Set();
  for (const entry of list || []) {
    const name = typeof entry === 'string' ? entry : entry && entry.name;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function attendanceEntryFromSnapshot(snapshot, ts) {
  const people = {};
  for (const ev of (snapshot && snapshot.events) || []) {
    if (!ev) continue;
    const duration = Number(ev.durationMin) > 0 ? Number(ev.durationMin) : DEFAULT_EVENT_MINUTES;
    for (const name of ev.reg || []) {
      if (!name) continue;
      const p = people[name] || (people[name] = { minutes: 0, events: [], id: null });
      if (ev.name && !p.events.includes(ev.name)) p.events.push(ev.name);
      if (duration > p.minutes) p.minutes = duration;
    }
  }
  for (const [name, person] of Object.entries((snapshot && snapshot.people) || {})) {
    const p = people[name];
    if (p && person && person.id && !p.id) p.id = String(person.id);
  }
  return { date: snapshot.date, time: snapshot.time, updated: ts, people };
}

function ensureAttendanceSeeded(attendance, snapshots, ts) {
  const out = attendance && typeof attendance === 'object' && attendance.slots
    ? { ...attendance, slots: { ...attendance.slots } }
    : { updated: ts, days: CONFIG.days.slice(), startAtOrAfterMinutes: CONFIG.startAtOrAfterMinutes, slots: {} };
  out.days = CONFIG.days.slice();
  out.startAtOrAfterMinutes = CONFIG.startAtOrAfterMinutes;
  for (const [key, snap] of Object.entries(snapshots || {})) {
    if (!snap || out.slots[key]) continue;
    const entry = attendanceEntryFromSnapshot(snap, ts);
    if (Object.keys(entry.people).length) out.slots[key] = entry;
  }
  return out;
}

function updateAttendanceSlots(attendance, snapshots, slotKeys, ts) {
  const out = ensureAttendanceSeeded(attendance, {}, ts);
  for (const key of slotKeys) {
    const snap = snapshots[key];
    if (!snap) continue;
    const entry = attendanceEntryFromSnapshot(snap, ts);
    if (Object.keys(entry.people).length) out.slots[key] = entry;
    else delete out.slots[key];
  }
  out.updated = ts;
  return out;
}

function ensureMember(list, name, ts) {
  let m = list[name];
  if (!m) {
    m = list[name] = {
      name,
      id: null,
      firstSeen: ts,
      lastSeen: ts,
      firstDate: null,
      lastDate: null,
      sessions: 0,
      minutes: 0,
      lastEvent: '',
      guest: isGuestName(name),
      days: {},
    };
  }
  if (!m.days || typeof m.days !== 'object') m.days = {};
  return m;
}

function bumpMemberDay(member, date, sessionDelta, minuteDelta) {
  if (!date) return;
  if (!member.days || typeof member.days !== 'object') member.days = {};
  const day = member.days[date];
  const cur = Array.isArray(day) ? day : [Number(day && day.sessions) || 0, Number(day && day.minutes) || 0];
  const sessions = Math.max(0, cur[0] + sessionDelta);
  const minutes = Math.max(0, cur[1] + minuteDelta);
  if (!sessions && !minutes) delete member.days[date];
  else member.days[date] = [sessions, minutes];
}

function applyOccurrenceDelta(list, prevOcc, nextOcc, idsByName, ts) {
  const prevPeople = new Set((prevOcc && prevOcc.people) || []);
  const nextPeople = new Set((nextOcc && nextOcc.people) || []);
  for (const name of prevPeople) {
    if (nextPeople.has(name)) continue;
    const m = list[name];
    if (!m) continue;
    const duration = Number(prevOcc.durationMin) || DEFAULT_EVENT_MINUTES;
    m.sessions = Math.max(0, (m.sessions || 0) - 1);
    m.minutes = Math.max(0, (m.minutes || 0) - duration);
    bumpMemberDay(m, prevOcc.date, -1, -duration);
  }
  for (const name of nextPeople) {
    const added = !prevPeople.has(name);
    const m = ensureMember(list, name, ts);
    const id = idsByName && idsByName.get(name);
    if (id) m.id = String(id);
    if (!added) continue;
    const duration = Number(nextOcc.durationMin) > 0 ? Number(nextOcc.durationMin) : DEFAULT_EVENT_MINUTES;
    m.sessions = (m.sessions || 0) + 1;
    m.minutes = (m.minutes || 0) + duration;
    bumpMemberDay(m, nextOcc.date, 1, duration);
    if (!m.firstDate || nextOcc.date < m.firstDate) m.firstDate = nextOcc.date;
    if (!m.lastDate || nextOcc.date >= m.lastDate) {
      m.lastDate = nextOcc.date;
      m.lastEvent = nextOcc.name || '';
    }
    m.lastSeen = ts;
  }
}

function seedMembersFromSnapshots(snapshots, ts) {
  const out = { updated: ts, list: {}, occurrences: {} };
  for (const snap of Object.values(snapshots || {})) {
    if (!snap || !snap.date) continue;
    for (const ev of snap.events || []) {
      if (!ev) continue;
      const people = rosterNames(ev.reg);
      if (!people.length) continue;
      const occ = {
        date: snap.date,
        time: snap.time,
        name: ev.name || '',
        number: ev.number || '',
        durationMin: Number(ev.durationMin) > 0 ? Number(ev.durationMin) : DEFAULT_EVENT_MINUTES,
        people,
      };
      const key = occurrenceKey(occ);
      if (out.occurrences[key]) continue;
      out.occurrences[key] = occ;
      const ids = new Map();
      for (const name of people) {
        const person = snap.people && snap.people[name];
        if (person && person.id) ids.set(name, person.id);
      }
      applyOccurrenceDelta(out.list, null, occ, ids, ts);
    }
  }
  return out;
}

function updateMembers(prevMembers, occurrenceMap, occurrences, fetchedDates, todayStr, ts) {
  const base = prevMembers && prevMembers.list && prevMembers.occurrences
    ? prevMembers
    : { updated: ts, list: {}, occurrences: {} };
  const list = {};
  for (const [name, m] of Object.entries(base.list || {})) {
    list[name] = { ...m, days: m && m.days && typeof m.days === 'object' ? { ...m.days } : {} };
  }
  const prevOcc = base.occurrences || {};
  const nextOcc = { ...prevOcc };
  const currentKeys = new Set();

  for (const occ of occurrences) {
    const key = occurrenceKey(occ);
    currentKeys.add(key);
    const built = occurrenceMap.get(key);
    if (!built) continue;
    applyOccurrenceDelta(list, prevOcc[key] || null, built.occ, built.ids, ts);
    nextOcc[key] = built.occ;
  }

  for (const [key, old] of Object.entries(prevOcc)) {
    if (currentKeys.has(key)) continue;
    const date = (old && old.date) || key.slice(0, 10);
    if (!fetchedDates.has(date)) continue;
    if (date >= todayStr) applyOccurrenceDelta(list, old, null, new Map(), ts);
    delete nextOcc[key];
  }
  for (const [key, occ] of Object.entries(nextOcc)) {
    if (occ && occ.date && occ.date < todayStr) delete nextOcc[key];
  }
  const currentYear = String(todayStr || '').slice(0, 4);
  if (currentYear) {
    for (const m of Object.values(list)) {
      if (!m.days) continue;
      for (const date of Object.keys(m.days)) {
        if (date.slice(0, 4) < currentYear) delete m.days[date];
      }
    }
  }
  return { ...base, updated: ts, list, occurrences: nextOcc };
}

async function readWeek(startLocal) {
  const end = new Date(startLocal); end.setDate(end.getDate() + 7);
  const last = new Date(startLocal); last.setDate(last.getDate() + 6);
  const kd = (d) => ({ Year: d.getFullYear(), Month: d.getMonth() + 1, Day: d.getDate() });
  const criteria = {
    startDate: startLocal.toISOString(), end: end.toISOString(),
    Date: startLocal.toUTCString(), orgId: CONFIG.orgId, TimeZone: 'America/New_York',
    KendoStart: kd(startLocal), KendoEnd: kd(last),
    Categories: [], EventTagIds: [], CostTypeId: '', MemberId: '', FamilyId: '', FamilyMemberIds: '',
    EventSessionIds: [], ViewType: 'View', MonthlySelectedDate: '',
    IsLeagueCalendar: 'False', IncludeLeagues: 'True', IncludeRoundRobins: 'False',
  };
  const body = new URLSearchParams({ jsonData: JSON.stringify(criteria), sort: '', group: '', filter: '' });
  const r = await fetch(`https://app.courtreserve.com/Online/Calendar/ReadCalendarEvents/${CONFIG.orgId}`, {
    method: 'POST', body,
    headers: {
      'User-Agent': DEFAULT_UA,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
  });
  if (!r.ok) throw new Error(`calendar HTTP ${r.status}`);
  const j = await r.json();
  return j.Data || [];
}

// Participants of one reservation, as [{ name, id }] for registrants and waitlist, plus capacity.
//
// Asking ApiDetails with the portal's React headers ("X-Requested-By: ReactApp" + ajaxCall)
// makes it answer with the portal JSON model instead of the legacy HTML tables. The JSON is the
// only variant that carries each registrant's OrganizationMemberId (the member barcode number);
// the HTML tables only expose names. The HTML tables stay as a fallback.
async function readParticipants(number) {
  const apiUri = new URL('https://app.courtreserve.com/Online/EventsApi/ApiDetails');
  apiUri.searchParams.set('id', CONFIG.orgId);
  apiUri.searchParams.set('number', number);
  apiUri.searchParams.set('ajaxCall', 'true');
  const r = await fetch(apiUri.toString(), {
    headers: {
      'User-Agent': DEFAULT_UA,
      'X-Requested-With': 'XMLHttpRequest',
      'X-Requested-By': 'ReactApp',
      'reactsubmit': 'true',
      'uiculture': 'en-US',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': `https://app.courtreserve.com/Online/Events/Details/${CONFIG.orgId}?number=${number}`,
    }
  });
  if (!r.ok) throw new Error(`ApiDetails HTTP ${r.status}`);
  const payload = await r.text();

  let model = null;
  let json = null;
  try {
    json = JSON.parse(payload);
    model = json && json.Data && json.Data.EventData;
  } catch { /* legacy HTML response */ }

  if (model) {
    const result = participantsFromModel(model);
    console.log(`[ApiDetails] Event ${number}: ${result.reg.length} registrants `
      + `(${result.reg.filter((p) => p.id).length} with member id), ${result.wait.length} waitlisted`);
    return result;
  }

  if (json && (json.isValid === false || json.Data === 'NotFound' || json.data === 'NotFound')) {
    throw new Error(`ApiDetails: event ${number} not found`);
  }

  return participantsFromHtml(number, payload);
}

// Portal JSON model (Data.EventData). Registrants carry OrganizationMemberId; waitlist entries
// only expose MemberId, so their id stays null. Guests are appended the way the portal labels
// them ("Name (G)").
function participantsFromModel(ev) {
  const nameOf = (m) => clean(m.FullName || `${m.FirstName || ''} ${m.LastName || ''}`);
  const orgId = (m) => (m.OrganizationMemberId != null ? String(m.OrganizationMemberId) : null);
  const entry = (m, suffix = '') => ({ name: nameOf(m) + suffix, id: orgId(m) });

  const reg = (ev.AllRegisteredMembers || [])
    .filter((m) => m.IsCancelled !== true)
    .map((m) => entry(m))
    .concat((ev.ReservationGuests || [])
      .filter((g) => g.IsCancelled !== true)
      .map((g) => entry(g, ' (G)')))
    .filter((p) => p.name);

  const wait = (ev.ReservationWaitListMembers || [])
    .filter((m) => m.IsCancelled !== true)
    .map((m) => entry(m))
    .filter((p) => p.name);

  const max = Number(ev.MaxPlayers);
  let capacity = Number.isFinite(max) && max > 0 ? max : null;
  const places = Number(ev.PlacesAvailable);
  let spotsRemaining = Number.isFinite(places) && ev.PlacesAvailable != null ? Math.max(0, places) : null;
  if (spotsRemaining == null && capacity != null) spotsRemaining = Math.max(0, capacity - reg.length);
  if (spotsRemaining == null && ev.IsFull === true) spotsRemaining = 0;

  return { reg, wait, capacity, spotsRemaining };
}

// Fallback: the legacy HTML tables. Names only - member ids are scraped from the row markup if
// CourtReserve ever adds them there.
function participantsFromHtml(number, detailHtml) {
  const extract = (sectionTestId) => {
    const tableRegex = new RegExp(`data-testid="${sectionTestId}"[\\s\\S]*?<\\/tbody>`, 'i');
    const match = tableRegex.exec(detailHtml);
    if (!match) return null;
    const rowRegex = /<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/gi;
    const out = [];
    let rMatch;
    while ((rMatch = rowRegex.exec(match[0])) !== null) {
      const cleaned = clean(rMatch[1].replace(/<[^>]*>/g, ''));
      if (!cleaned) continue;
      const idMatch = /(?:organizationmemberid|orgmemberid|memberid)["'\s:=]+(\d+)/i.exec(rMatch[0]);
      out.push({ name: cleaned, id: idMatch ? idMatch[1] : null });
    }
    return out;
  };

  const reg = extract('registrants-table-body');
  const wait = extract('waitlisted-table-body');
  // Neither table at all means this is an error/challenge page, not an empty event: fail the
  // slot instead of overwriting a good roster with nothing.
  if (!reg && !wait) throw new Error('ApiDetails: unexpected payload (no participants table)');

  console.log(`[ApiDetails] Event ${number}: HTML fallback, ${reg.length} registrants, ${wait.length} waitlisted`);

  // Extract capacity / spots from the detail page HTML
  let capacity = null;
  let spotsRemaining = null;

  // Pattern 0: "FULL" or "Event Full" → no spots remaining
  if (/\bfull\b/i.test(detailHtml)) {
    spotsRemaining = 0;
  }

  // Pattern 1: "X of Y spots remaining" or "X / Y spots" → X=remaining, Y=capacity
  const ofMatch = detailHtml.match(/(\d+)\s*(?:\/|of)\s*(\d+)\s*(?:spots?|spaces?)/i);
  if (ofMatch) {
    spotsRemaining = parseInt(ofMatch[1], 10);
    capacity = parseInt(ofMatch[2], 10);
  }

  // Pattern 2: "X spots remaining" or "X spots left" or "X available"
  if (spotsRemaining == null) {
    const remMatch = detailHtml.match(/(?:spots?|spaces?)\s*(?:remaining|left|available)[^<>]*?(\d+)/i);
    if (remMatch) spotsRemaining = parseInt(remMatch[1], 10);
    else {
      const remMatch2 = detailHtml.match(/(\d+)\s*(?:spots?|spaces?)\s*(?:remaining|left|available)/i);
      if (remMatch2) spotsRemaining = parseInt(remMatch2[1], 10);
    }
  }

  // Pattern 3: "Capacity: Y" or "Y total spots" or "Max: Y"
  if (capacity == null) {
    const capText = detailHtml.match(/(?:capacity|total spots|max members|max participants)[^<>]*?(\d+)/i);
    if (capText) capacity = parseInt(capText[1], 10);
  }

  // Compute whichever is missing
  if (capacity != null && spotsRemaining == null) {
    spotsRemaining = Math.max(0, capacity - reg.length);
  } else if (spotsRemaining != null && capacity == null) {
    capacity = reg.length + spotsRemaining;
  }

  // Fallback: JSON-embedded data
  if (capacity == null) {
    const jsonMatch = detailHtml.match(/"(?:capacity|totalSpots|maxMembers|MaxCapacity)"\s*:\s*(\d+)/i);
    if (jsonMatch) capacity = parseInt(jsonMatch[1], 10);
    if (capacity != null) spotsRemaining = Math.max(0, capacity - reg.length);
  }

  return { reg, wait, capacity, spotsRemaining };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function main() {
  let state = { snapshots: {}, log: [], initialized: false };
  try {
    const res = await fetch(CONFIG.stateUrl);
    if (res.ok) state = await res.json();
  } catch (e) {
    console.log('Starting with fresh state history.');
  }

  const now = new Date();
  const nyParts = zonedParts(now, 'America/New_York');
  const [nyY, nyM, nyD] = nyParts.dateStr.split('-').map(Number);
  const today = new Date(nyY, nyM - 1, nyD);
  const weekStarts = Array.from({ length: CONFIG.weeksAhead }, (_, i) => {
    const d = new Date(today); d.setDate(d.getDate() + 7 * i); return d;
  });

  let events = [];
  const fetchedDates = new Set();
  for (const ws of weekStarts) {
    try {
      events = events.concat(await readWeek(ws));
      for (let i = 0; i < 7; i++) {
        const d = new Date(ws); d.setDate(d.getDate() + i);
        fetchedDates.add(localDateKey(d));
      }
    } catch (e) { console.error(e.message); }
  }

  const occurrences = parseEventOccurrences(events);
  const slots = buildSlots(events, now);
  const eventNumbers = [...new Set(occurrences.map((o) => o.number).filter(Boolean))];
  const nameByNumber = new Map();
  for (const occ of occurrences) {
    if (occ.number && occ.name && !nameByNumber.has(occ.number)) nameByNumber.set(occ.number, occ.name);
  }
  const fetchedByNumber = await pool(eventNumbers, CONFIG.concurrency, async (number) => {
    try {
      return { number, result: await readParticipants(number) };
    } catch (e) {
      console.error(`Failed to read participants for event ${number} (${nameByNumber.get(number) || 'Unknown event'}):`, e.message);
      return { number, result: null };
    }
  });
  const resultsByNumber = new Map(fetchedByNumber.map(({ number, result }) => [number, result]));
  const targets = slots.flatMap((s) => s.events.map((e) => ({ slot: s, ev: e })));
  const results = targets.map(({ ev }) => (ev.number ? resultsByNumber.get(ev.number) || null : null));

  const occurrenceMap = new Map();
  for (const occ of occurrences) {
    const key = occurrenceKey(occ);
    if (occurrenceMap.has(key)) continue;
    const result = occ.number ? resultsByNumber.get(occ.number) : null;
    if (!result) continue;
    const ids = new Map();
    for (const entry of result.reg || []) {
      if (entry && typeof entry === 'object' && entry.name && entry.id) ids.set(entry.name, String(entry.id));
    }
    occurrenceMap.set(key, {
      ids,
      occ: {
        date: occ.date,
        time: occ.time,
        name: occ.name,
        number: occ.number || '',
        durationMin: Number(occ.durationMin) > 0 ? Number(occ.durationMin) : DEFAULT_EVENT_MINUTES,
        people: rosterNames(result.reg),
      },
    });
  }

  const ts = Date.now();
  const newLog = [];
  const snapshots = { ...state.snapshots };
  const membersBase = state.members && state.members.list && state.members.occurrences
    ? state.members
    : seedMembersFromSnapshots(state.snapshots, ts);
  let attendance = ensureAttendanceSeeded(state.attendance, state.snapshots, ts);
  const failedBySlot = new Map();
  targets.forEach((t, i) => {
    const entry = failedBySlot.get(t.slot.key) || { total: 0, failed: 0 };
    entry.total += 1;
    if (!results[i]) entry.failed += 1;
    failedBySlot.set(t.slot.key, entry);
  });

  for (const slot of slots) {
    const slotFailures = failedBySlot.get(slot.key);
    // If every event in the slot failed, leave the previous snapshot untouched.
    if (slotFailures && slotFailures.failed === slotFailures.total) continue;
    const prev = state.snapshots[slot.key];
    const prevEvents = new Map(((prev && prev.events) || []).map((e) => [e.name, e]));
    const perEvent = targets.map((t, i) => ({ t, r: results[i] }))
      .filter(({ t }) => t.slot === slot)
      .map(({ t, r }) => {
        if (r) return { eventName: t.ev.name, reg: r.reg, wait: r.wait, capacity: r.capacity, spotsRemaining: r.spotsRemaining };
        const previous = previousEventParticipants(prev, t.ev.name);
        const prevEvent = prevEvents.get(t.ev.name);
        const capacity = t.ev.capacity != null ? t.ev.capacity
          : (prevEvent && prevEvent.capacity != null ? prevEvent.capacity : null);
        let spotsRemaining = t.ev.spotsRemaining != null ? t.ev.spotsRemaining
          : (prevEvent && prevEvent.spotsRemaining != null ? prevEvent.spotsRemaining : null);
        if (spotsRemaining == null && capacity != null) {
          const signed = t.ev.signed != null ? Number(t.ev.signed) : previous.reg.length;
          spotsRemaining = Math.max(0, capacity - (Number.isFinite(signed) ? signed : previous.reg.length));
        }
        return { eventName: t.ev.name, reg: previous.reg, wait: previous.wait, capacity, spotsRemaining };
      });
    const people = mergePeople(perEvent);
    
    if (!prev && state.initialized) {
      newLog.push({ ts, slot: slot.key, label: slotLabel(slot), type: 'tracking', name: '', ev: slot.events.map((e) => e.name).join(' / '),
        note: `${Object.values(people).filter((p) => p.status === 'reg').length} registered, ${Object.values(people).filter((p) => p.status === 'wait').length} waitlisted` });
    } else if (prev) {
      diffSlot(prev.people, people).forEach((c) => newLog.push({ ts, slot: slot.key, label: slotLabel(slot), ...c }));
    }
    // Build per-event name map for snapshot
    const perEventMap = {};
    for (const pe of perEvent) {
      perEventMap[pe.eventName] = { reg: pe.reg, wait: pe.wait, capacity: pe.capacity, spotsRemaining: pe.spotsRemaining };
    }
    snapshots[slot.key] = {
      key: slot.key, date: slot.date, time: slot.time,
      events: slot.events.map((e) => ({
        name: e.name,
        number: e.number,
        signed: e.signed,
        waitCount: e.wait,
        capacity: (perEventMap[e.name] || {}).capacity != null ? perEventMap[e.name].capacity : e.capacity,
        spotsRemaining: (perEventMap[e.name] || {}).spotsRemaining != null ? perEventMap[e.name].spotsRemaining : e.spotsRemaining,
        durationMin: e.durationMin || null,
        reg: namesOf((perEventMap[e.name] || {}).reg),
        wait: namesOf((perEventMap[e.name] || {}).wait),
      })),
      people, updated: ts
    };
  }

  state.snapshots = snapshots;
  const processedSlotKeys = slots.filter((slot) => {
    const f = failedBySlot.get(slot.key);
    return !f || f.failed !== f.total;
  }).map((slot) => slot.key);
  state.attendance = updateAttendanceSlots(attendance, snapshots, processedSlotKeys, ts);
  const nowSlotKey = `${nyParts.dateStr} ${nyParts.timeStr}`;
  const activeSlotKeys = new Set(slots.map((s) => s.key));
  for (const key of Object.keys(state.attendance.slots || {})) {
    const date = key.slice(0, 10);
    if (key > nowSlotKey && fetchedDates.has(date) && !activeSlotKeys.has(key)) {
      delete state.attendance.slots[key];
    }
  }
  state.members = updateMembers(membersBase, occurrenceMap, occurrences, fetchedDates, nyParts.dateStr, ts);
  state.log = newLog.reverse().concat(state.log || []).slice(0, CONFIG.maxLogEntries);
  state.lastRun = ts;
  state.initialized = true;

  console.log('Uploading updated state to AWS Lambda...');
  const uploadRes = await fetch(CONFIG.upload.url, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json', 
      'X-Watcher-Token': CONFIG.upload.token 
    },
    body: JSON.stringify({ 
      updated: state.lastRun, 
      snapshots: state.snapshots, 
      log: state.log.slice(0, CONFIG.upload.maxLog),
      attendance: state.attendance,
      members: state.members
    })
  });

  console.log('Upload completed with status:', uploadRes.status);
}

main().catch(console.error);