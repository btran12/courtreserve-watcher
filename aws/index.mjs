import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({});
const BUCKET_NAME = process.env.BUCKET_NAME; // Set in Lambda environment variables
const STATE_KEY = 'courtreserve-watcher/state.json';

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CONFIG = {
  orgId: '17397',
  days: [1, 2, 3, 4, 5],
  // Evening starts at 7:00 PM. Events that begin earlier but are still running at
  // 7:00 PM (e.g. 6–8 PM) are tracked too; see buildSlots().
  startAtOrAfterMinutes: 19 * 60,
  weeksAhead: 3,
  courtDaysAhead: 7, // only the next week of court availability is needed
  snapshotKeepDays: 14, // drop tracked slots + log lines older than this so state.json stays small
  maxLogEntries: 500,
  concurrency: 3,
  courtSchedulerId: '22028', // sId from /Online/Reservations/Bookings/{orgId}?sId=...
  timeZone: 'America/New_York',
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

function parseEventOccurrences(events) {
  const seen = new Set();
  const occurrences = [];
  for (const ev of events) {
    if (seen.has(ev.ReservationId)) continue;
    seen.add(ev.ReservationId);
    const start = parseMsDate(ev.Start);
    const end = parseMsDate(ev.End);
    if (!start) continue;
    const p = zonedParts(start, ev.TimeZone || CONFIG.timeZone);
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

function isTrackedOccurrence(occ) {
  if (occ.isLeague || occ.tournamentId) return false;
  // Track the evening: an event that starts at/after 7:00 PM, or one still running at
  // 7:00 PM (e.g. a 6–8 PM event). Real instants keep this correct across midnight.
  const eveningStartMs = occ.startMs + (CONFIG.startAtOrAfterMinutes - occ.minutes) * 60000;
  const startsInEvening = occ.startMs >= eveningStartMs;
  const runsThroughEvening = occ.endMs != null && occ.endMs > eveningStartMs;
  return CONFIG.days.includes(occ.dow) && (startsInEvening || runsThroughEvening);
}

function buildSlots(occurrences, now) {
  const slots = new Map();
  for (const occ of occurrences) {
    if (occ.endMs != null && occ.endMs < now) continue;
    if (!isTrackedOccurrence(occ)) continue;
    const key = `${occ.date} ${occ.time}`;
    if (!slots.has(key)) slots.set(key, { key, date: occ.date, time: occ.time, events: [] });
    slots.get(key).events.push({
      number: occ.number,
      name: occ.name,
      signed: occ.signed,
      wait: occ.wait,
      capacity: occ.capacity,
      spotsRemaining: occ.spotsRemaining,
      durationMin: occ.durationMin,
    });
  }
  return [...slots.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// Every event for each local day, independent of the participant-tracking filter. The open-courts
// timeline uses this to label blocked time for events that are not roster-tracked.
function buildEventDays(occurrences) {
  const days = {};
  for (const occ of occurrences) {
    if (!days[occ.date]) days[occ.date] = [];
    days[occ.date].push({
      time: occ.time,
      durationMin: occ.durationMin,
      name: occ.name,
      number: occ.number,
      signed: occ.signed,
      waitCount: occ.wait,
      capacity: occ.capacity,
      spotsRemaining: occ.spotsRemaining,
    });
  }
  for (const list of Object.values(days)) {
    list.sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
  }
  return days;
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

// If one event is removed from a multi-event slot, ignore only that event's people when
// diffing so a deletion is not reported as everyone leaving a roster.
function restrictPreviousPeople(prevPeople, eventNames) {
  const out = {};
  for (const [name, person] of Object.entries(prevPeople || {})) {
    if (!person) continue;
    const ev = Array.isArray(person.ev) ? person.ev : null;
    if (!ev || !ev.length) { out[name] = person; continue; }
    const kept = ev.filter((n) => eventNames.has(n));
    if (!kept.length) continue;
    out[name] = kept.length === ev.length ? person : { ...person, ev: kept };
  }
  return out;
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
// Snapshots are pruned after a couple of weeks, which is fine for the schedule but throws away
// the year-end totals. Two small ledgers are kept in state.json forever instead:
//
//   state.attendance.slots[slotKey] = { date, time, people: { name: { id, minutes, events } } }
//     Registered players of the tracked evening window (CONFIG.days + startAtOrAfterMinutes),
//     one entry per player per slot, updated while the slot is still upcoming/current.
//
//   state.members = { list: { name: { id, sessions, minutes, firstDate, lastDate, ... } },
//                     occurrences: { occurrenceKey: { date, time, name, number, durationMin, people } } }
//     Every registered player seen in ANY calendar event (all hours, including daytime events).
//     `occurrences` is only the current scan window; once it ages out its contribution stays in
//     `list` and the roster entry is dropped to keep state.json bounded.

const DEFAULT_EVENT_MINUTES = 120;

function isGuestName(name) {
  return /\(G\)$/.test(String(name || '').trim());
}

function occurrenceKey(occ) {
  return `${occ.date} ${occ.time} ${occ.number || occ.name}`;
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
      // A player listed in two overlapping events at the same time only played one session length.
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
    if (!built) continue; // detail lookup failed: keep the previous roster for this occurrence
    applyOccurrenceDelta(list, prevOcc[key] || null, built.occ, built.ids, ts);
    nextOcc[key] = built.occ;
  }

  for (const [key, old] of Object.entries(prevOcc)) {
    if (currentKeys.has(key)) continue;
    const date = (old && old.date) || key.slice(0, 10);
    if (!fetchedDates.has(date)) continue; // that week failed to fetch: preserve what we had
    if (date >= todayStr) applyOccurrenceDelta(list, old, null, new Map(), ts);
    delete nextOcc[key];
  }
  // Past occurrences have already been folded into the member totals.
  for (const [key, occ] of Object.entries(nextOcc)) {
    if (occ && occ.date && occ.date < todayStr) delete nextOcc[key];
  }
  // Day buckets only power the current week/month/year views; keep the current and upcoming year.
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
  if (!j || !Array.isArray(j.Data)) throw new Error('calendar: unexpected payload');
  return j.Data;
}

// Participants of one reservation, as [{ name, id }] for registrants and waitlist, plus capacity.
//
// The Events/Details page is a React SPA shell, so we call the details API it uses directly.
// Asking that endpoint with the portal's React headers ("X-Requested-By: ReactApp" + ajaxCall)
// makes it answer with the portal JSON model instead of the legacy HTML tables. The JSON is the
// only variant that carries each registrant's OrganizationMemberId (the member barcode number);
// the HTML tables only ever expose names. The HTML tables are still parsed as a fallback in case
// the endpoint ever stops honouring those headers.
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
// only expose MemberId, so their id stays null. Guests are appended to the registrants the same
// way the member portal labels them ("Name (G)").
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

const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const localDateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ── Court availability (per-court free windows) ──────────────────────────────
// The member portal scheduler gets its grid from /Online/Reservations/ReadConsolidated, which
// returns every visible slot of the day with the courts that are still bookable
// (AvailableCourtIds). That is the only publicly reachable source that also reflects OTHER
// MEMBERS' reservations (the grey "Reserved" blocks) and court closures - the older
// /api/scheduler/member-expanded endpoint only ever returns public events for anonymous
// callers, which is why "open courts" used to over-report free time.

const BOOKINGS_URL = () => `https://app.courtreserve.com/Online/Reservations/Bookings/${CONFIG.orgId}?sId=${CONFIG.courtSchedulerId}`;

// X-Requested-By: ReactApp is what makes the Bookings URL answer with the scheduler model JSON
// instead of the legacy Kendo HTML page.
const CLIENT_HEADERS = {
  'User-Agent': DEFAULT_UA,
  'X-Requested-With': 'XMLHttpRequest',
  'X-Requested-By': 'ReactApp',
  Accept: 'application/json, text/plain, */*',
  'Content-Type': 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  reactsubmit: 'true',
  uiculture: 'en-US',
};

function msDate(value) {
  const m = /\/Date\((-?\d+)\)\//.exec(String(value || ''));
  return m ? new Date(Number(m[1])) : null;
}

async function readCourtConfig() {
  const url = BOOKINGS_URL();
  // The JSON view is tied to a portal session, so warm up cookies first.
  const shell = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA } });
  const cookie = (shell.headers.getSetCookie ? shell.headers.getSetCookie() : [])
    .map((c) => c.split(';')[0]).join('; ');
  await shell.text();
  const r = await fetch(url, { headers: { ...CLIENT_HEADERS, Pragma: 'no-cache', 'Cache-Control': 'no-cache', Referer: url, ...(cookie ? { Cookie: cookie } : {}) } });
  if (!r.ok) throw new Error(`bookings HTTP ${r.status}`);
  const j = await r.json();
  const model = j && j.Data && j.Data.Model;
  if (!model) throw new Error('bookings: no scheduler model');
  const courts = (model.Courts || [])
    .filter((c) => c.CanBeBookedOnMemberPortal !== false && c.IsDisabled !== true)
    .map((c) => ({ id: String(c.Id), name: clean(c.Label) }));
  const open = msDate(model.StartTime);
  const close = msDate(model.EndTime);
  // StartTime/EndTime in the model are wall-clock values encoded as UTC (5:00 AM => 05:00Z),
  // unlike the per-slot Start/End values, which are real instants.
  const wallClock = (d) => (d ? d.getUTCHours() * 60 + d.getUTCMinutes() : null);
  return {
    url,
    cookie,
    costTypeId: model.CostTypeId,
    minInterval: Number(model.MinInterval) || 30,
    courtIds: courts.map((c) => c.id).join(','),
    openMin: wallClock(open) ?? 0,
    closeMin: wallClock(close) || 24 * 60,
    courts,
  };
}

async function readCourtSlots(cfg, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const criteria = {
    orgId: Number(CONFIG.orgId), timeZone: CONFIG.timeZone, browserTimeZone: CONFIG.timeZone,
    uiCulture: 'en-US', costTypeId: cfg.costTypeId, customSchedulerId: CONFIG.courtSchedulerId,
    reservationMinInterval: cfg.minInterval, selectedCourtIds: cfg.courtIds,
    selectedInstructorIds: '', memberIds: '', memberFamilyId: null, embedCodeId: null,
    isAdmin: false, hideReservationDetailsOnMemberPortalScheduler: true, openMatchesOnly: false,
    shortDto: true, kendoDate: { year: y, month: m, day: d },
  };
  const url = `https://app.courtreserve.com/Online/Reservations/ReadConsolidated/${CONFIG.orgId}`
    + `?page=1&pageSize=1000&take=1000&skip=0&jsonData=${encodeURIComponent(JSON.stringify(criteria))}`;
  const r = await fetch(url, {
    headers: { ...CLIENT_HEADERS, Referer: cfg.url, ...(cfg.cookie ? { Cookie: cfg.cookie } : {}) },
  });
  if (!r.ok) throw new Error(`consolidated HTTP ${r.status}`);
  const j = await r.json();
  return (j && (j.Data || j.data)) || [];
}

// Free [start, end] windows per court for one day, as 'HH:MM' pairs, derived from the
// per-slot availability the booking page itself renders (events, member reservations, closures).
// The booking feed reports 30-minute slots and rounds event starts up to the next slot (a 7:15 PM
// event appears blocked from 7:30 PM). Use the exact calendar event start/end times to trim/extend
// the free windows for the courts whose availability changes in the adjacent slot.
function freeWindowsFromSlots(cfg, items, dateStr, fromMin, events = []) {
  const toMin = (date) => {
    const p = zonedParts(date, CONFIG.timeZone);
    if (p.dateStr < dateStr) return 0;
    if (p.dateStr > dateStr) return 24 * 60;
    return p.minutes;
  };
  const free = {};
  cfg.courts.forEach((c) => { free[c.id] = []; });
  const slots = [];
  for (const it of items) {
    const start = msDate(it.Start);
    const end = msDate(it.End);
    if (!start || !end) continue;
    const s = toMin(start);
    const e = toMin(end);
    if (e <= s) continue;
    const ids = new Set(it.IsClosed ? [] : (it.AvailableCourtIds || []).map(String).filter((id) => free[id]));
    slots.push({ s, e, ids });
    for (const id of ids) {
      const list = free[id];
      const last = list[list.length - 1];
      if (last && s - last[1] <= 1) last[1] = Math.max(last[1], e);
      else list.push([s, e]);
    }
  }
  slots.sort((a, b) => a.s - b.s || a.e - b.e);

  const parseMinutes = (t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const startTrim = new Map();
  const endExtend = new Map();
  const eventRanges = [];
  for (const ev of events || []) {
    const es = parseMinutes(ev.time);
    if (es == null || es < 0 || es >= 24 * 60) continue;
    const startSlot = slots.find((sl) => sl.s < es && es < sl.e);
    if (startSlot) {
      const prior = startTrim.get(startSlot.s);
      if (prior == null || es < prior) startTrim.set(startSlot.s, es);
    }
    const duration = Number(ev.durationMin);
    if (!Number.isFinite(duration) || duration <= 0) continue;
    const ee = Math.min(es + duration, 24 * 60);
    if (ee <= 0 || ee >= 24 * 60) continue;
    eventRanges.push({ es, ee });
    const endSlot = slots.find((sl) => sl.s < ee && ee < sl.e);
    if (endSlot) {
      const prior = endExtend.get(endSlot.s);
      if (prior == null || ee > prior) endExtend.set(endSlot.s, ee);
    }
  }

  // If an event ends on the slot boundary, it may occupy the same courts through the whole slot;
  // without court assignments we keep the boundary rather than risk showing occupied courts free.
  const boundaryEnd = new Set();
  for (const sl of slots) {
    if (eventRanges.some((r) => r.ee === sl.e && r.es < sl.e)) boundaryEnd.add(sl.s);
  }

  for (const slot of slots) {
    const next = slots.find((sl) => sl.s === slot.e);
    if (!next) continue;
    const trimAt = startTrim.get(slot.s);
    if (trimAt != null) {
      for (const court of cfg.courts) {
        const id = court.id;
        if (!slot.ids.has(id) || next.ids.has(id)) continue;
        for (const interval of free[id]) {
          if (interval[0] < trimAt && trimAt < interval[1]) { interval[1] = trimAt; break; }
        }
      }
    }
    const extendTo = endExtend.get(slot.s);
    if (extendTo != null && !boundaryEnd.has(slot.s)) {
      for (const court of cfg.courts) {
        const id = court.id;
        if (slot.ids.has(id) || !next.ids.has(id)) continue;
        for (const interval of free[id]) {
          if (interval[0] === slot.e) { interval[0] = extendTo; break; }
        }
      }
    }
  }

  const opening = Math.max(cfg.openMin, fromMin || 0);
  const closing = cfg.closeMin;
  const out = {};
  for (const [id, list] of Object.entries(free)) {
    out[id] = list
      .map(([s, e]) => [Math.max(s, opening), Math.min(e, closing)])
      .filter(([s, e]) => e - s > 0)
      .map(([s, e]) => [hhmm(s), hhmm(e)]);
  }
  return out;
}

async function readCourts(prev, todayStr, nowMin, eventDays = {}) {
  let cfg;
  try {
    cfg = await readCourtConfig();
  } catch (e) {
    console.error('Failed to read court scheduler config:', e.message);
    // Keep the last known good availability rather than reporting wrong free time, but still
    // drop the days that are already in the past so the payload cannot grow forever.
    return pruneCourtDays(prev, todayStr);
  }
  const dates = Array.from({ length: CONFIG.courtDaysAhead }, (_, i) => addDays(todayStr, i));
  const results = await pool(dates, CONFIG.concurrency, async (date) => {
    try {
      return freeWindowsFromSlots(cfg, await readCourtSlots(cfg, date), date, date === todayStr ? nowMin : 0, eventDays[date] || []);
    } catch (e) {
      console.error(`Failed to read court availability for ${date}:`, e.message);
      return null;
    }
  });
  const prevDays = (prev && prev.days) || {};
  const days = {};
  dates.forEach((date, i) => {
    if (results[i]) days[date] = { free: results[i], updated: Date.now() };
    else if (prevDays[date]) days[date] = prevDays[date];
  });
  return { open: hhmm(cfg.openMin), close: hhmm(cfg.closeMin), minInterval: cfg.minInterval, list: cfg.courts, days };
}

// Court availability is only ever kept for today onwards (one week ahead), so a failed run can
// never leave stale days behind.
function pruneCourtDays(courts, todayStr) {
  if (!courts || !courts.days) return courts;
  const days = {};
  for (const [date, day] of Object.entries(courts.days)) {
    if (date >= todayStr) days[date] = day;
  }
  return { ...courts, days };
}

// Retention: keep only the newest CONFIG.snapshotKeepDays of tracked slots and log lines.
// Slot keys start with the local date ('YYYY-MM-DD HH:MM'), so they can be compared as strings;
// log lines carry the same key in `slot`. Without this, every slot the watcher ever saw would be
// kept forever and state.json would keep growing.
function pruneState(state, todayStr) {
  const cutoff = addDays(todayStr, -CONFIG.snapshotKeepDays);
  let snapshots = 0;
  let logEntries = 0;

  const snap = state.snapshots || {};
  for (const key of Object.keys(snap)) {
    const date = (snap[key] && snap[key].date) || String(key).slice(0, 10);
    if (!date || date < cutoff) { delete snap[key]; snapshots += 1; }
  }
  state.snapshots = snap;

  const before = (state.log || []).length;
  state.log = (state.log || []).filter((l) => {
    const date = String((l && l.slot) || '').slice(0, 10);
    return !date || date >= cutoff; // keep lines we cannot date rather than lose them silently
  });
  logEntries = before - state.log.length;

  return { cutoff, snapshots, logEntries };
}

export const handler = async () => {
  let state = { snapshots: {}, log: [], initialized: false };
  
  // 1. Fetch current state directly from S3
  try {
    const s3Object = await s3.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: STATE_KEY }));
    const s3Body = await s3Object.Body.transformToString();
    state = JSON.parse(s3Body);
  } catch (e) {
    console.log('No existing state found or failed to read from S3. Starting fresh state.');
  }

  const now = new Date();
  const nyParts = zonedParts(now, 'America/New_York');
  const [nyY, nyM, nyD] = nyParts.dateStr.split('-').map(Number);
  const today = new Date(nyY, nyM - 1, nyD);
  const weekStarts = Array.from({ length: CONFIG.weeksAhead }, (_, i) => {
    const d = new Date(today); d.setDate(d.getDate() + 7 * i); return d;
  });
  const scanLastDate = addDays(nyParts.dateStr, CONFIG.weeksAhead * 7 - 1);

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
  const slots = buildSlots(occurrences, now.getTime());
  const eventDays = buildEventDays(occurrences);
  const currentEventNumbers = new Set(occurrences.map((o) => o.number).filter(Boolean));
  const occurrencesByKey = new Map();
  for (const occ of occurrences) {
    const key = `${occ.date} ${occ.time}`;
    const entry = occurrencesByKey.get(key) || { numbers: new Set(), names: new Set() };
    if (occ.number) entry.numbers.add(occ.number);
    if (occ.name) entry.names.add(occ.name);
    occurrencesByKey.set(key, entry);
  }
  // Read every event on the calendar (not just the tracked evening window) so the member list
  // aggregates players from daytime/all-hour events too. One request per event number per run.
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
    if (!result) continue; // failed detail lookup: updateMembers keeps the previous roster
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
  let attendance = ensureAttendanceSeeded(state.attendance, state.snapshots, ts);
  const membersBase = state.members && state.members.list && state.members.occurrences
    ? state.members
    : seedMembersFromSnapshots(state.snapshots, ts);

  for (const slot of slots) {
    const prev = state.snapshots[slot.key];
    const prevEvents = new Map(((prev && prev.events) || []).map((e) => [e.name, e]));
    for (const [name, prevEvent] of prevEvents) {
      if (slot.events.some((e) => e.name === name)) continue;
      if (prevEvent.number && currentEventNumbers.has(prevEvent.number)) continue;
      if (state.initialized) newLog.push({ ts, slot: slot.key, label: slotLabel(slot), type: 'removed', name, ev: name });
    }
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
      const trackedNames = new Set(slot.events.map((e) => e.name));
      const previousPeople = restrictPreviousPeople(prev.people, trackedNames);
      diffSlot(previousPeople, people).forEach((c) => newLog.push({ ts, slot: slot.key, label: slotLabel(slot), ...c }));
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

  // Remove tracked snapshots for dates that were refreshed successfully but no longer have a
  // matching calendar occurrence (the event was deleted or moved). Events that are still listed
  // at the same time (for example one that ended earlier today) keep their previous snapshot.
  for (const key of Object.keys(snapshots)) {
    const snap = snapshots[key];
    const date = (snap && snap.date) || String(key).slice(0, 10);
    if (!fetchedDates.has(date)) continue;
    const atKey = occurrencesByKey.get(key);
    const stillListed = !!atKey && !!snap && Array.isArray(snap.events) && snap.events.some((ev) =>
      (ev.number && atKey.numbers.has(ev.number)) || (!ev.number && ev.name && atKey.names.has(ev.name)));
    if (stillListed) continue;
    if (state.initialized && snap && Array.isArray(snap.events)) {
      for (const ev of snap.events) {
        if (ev.number && currentEventNumbers.has(ev.number)) continue;
        newLog.push({ ts, slot: key, label: slotLabel(snap), type: 'removed', name: ev.name || '', ev: ev.name || '' });
      }
    }
    delete snapshots[key];
    // A deleted/moved future slot should not count toward attendance; started/past slots stay.
    const nowSlotKey = `${nyParts.dateStr} ${nyParts.timeStr}`;
    if (key > nowSlotKey) delete attendance.slots[key];
  }
  state.snapshots = snapshots;
  state.attendance = updateAttendanceSlots(attendance, snapshots, slots.map((s) => s.key), ts);
  const nowSlotKey = `${nyParts.dateStr} ${nyParts.timeStr}`;
  const activeSlotKeys = new Set(slots.map((s) => s.key));
  for (const key of Object.keys(state.attendance.slots || {})) {
    const date = key.slice(0, 10);
    if (key > nowSlotKey && fetchedDates.has(date) && !activeSlotKeys.has(key)) {
      delete state.attendance.slots[key];
    }
  }
  state.members = updateMembers(membersBase, occurrenceMap, occurrences, fetchedDates, nyParts.dateStr, ts);

  // Replace the per-day event index for every date the calendar refresh covered. Failed week
  // fetches retain their previous entries rather than being mistaken for deleted events.
  const nextEventDays = { ...(state.eventDays && typeof state.eventDays === 'object' ? state.eventDays : {}) };
  for (const date of fetchedDates) delete nextEventDays[date];
  for (const [date, list] of Object.entries(eventDays)) {
    if (fetchedDates.has(date)) nextEventDays[date] = list;
  }
  for (const date of Object.keys(nextEventDays)) {
    if (date < nyParts.dateStr || date > scanLastDate) delete nextEventDays[date];
  }
  state.eventDays = nextEventDays;

  try {
    state.courts = await readCourts(state.courts, nyParts.dateStr, nyParts.minutes, state.eventDays);
  } catch (e) {
    console.error('Failed to read court availability:', e.message);
  }
  state.log = newLog.reverse().concat(state.log || []).slice(0, CONFIG.maxLogEntries);

  // Drop history older than CONFIG.snapshotKeepDays so the stored document cannot grow without
  // bound (the viewer only ever shows recent slots).
  const pruned = pruneState(state, nyParts.dateStr);
  if (pruned.snapshots || pruned.logEntries) {
    console.log(`Pruned ${pruned.snapshots} snapshot(s) and ${pruned.logEntries} log line(s) `
      + `older than ${pruned.cutoff}.`);
  }
  state.lastRun = ts;
  state.updated = ts;
  state.initialized = true;

  // 2. Save updated state directly back into S3
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET_NAME,
    Key: STATE_KEY,
    Body: JSON.stringify(state),
    ContentType: 'application/json',
    CacheControl: 'no-cache',
  }));

  console.log('Successfully updated state.json in S3.');
  return { statusCode: 200, body: 'Success' };
};