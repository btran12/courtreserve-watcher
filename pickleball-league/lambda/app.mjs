// HTTP API for DinkLeague. Framework-free router shared by the Lambda handler and the local dev server.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ApiError, addDays, availablePlayersForTeam, buildState, cleanLeagueOut, effectiveRoster,
  gameProblem, matchSummaryFromGames, pad2, planWeekSchedule, playersPerGameFor,
  sanitizeGamesInput, validateFinalMatch, validateLeague, validatePlayer, validateTeam,
} from './domain.mjs';

const PARTITION_PREFIX = 'API';
const MAX_BODY_BYTES = 512 * 1024;

const skFor = {
  league: 'LEAGUE',
  player: (id) => `PLAYER#${id}`,
  team: (id) => `TEAM#${id}`,
  week: (n) => `WEEK#${pad2(n)}`,
  match: (weekNumber, id) => `MATCH#${pad2(weekNumber)}#${id}`,
};

const errorCode = (status) => ({
  400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found',
  405: 'method_not_allowed', 409: 'conflict', 413: 'payload_too_large', 500: 'server_error',
}[status] || 'error');

const jsonResponse = (status, body) => ({
  statusCode: status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: body === undefined || status === 204 ? '' : JSON.stringify(body),
});

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8');
  const y = Buffer.from(String(b ?? ''), 'utf8');
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

const lowerHeaders = (headers = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : v;
  return out;
};

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const requireBody = (body) => {
  if (!isPlainObject(body)) throw new ApiError(400, 'A JSON request body is required.');
  return body;
};

const stamp = (nowFn) => nowFn();

function findLeague(items) {
  return items.find((i) => i.type === 'league') || null;
}

function requireLeague(items) {
  const league = findLeague(items);
  if (!league) throw new ApiError(409, 'Set up the league first.');
  return league;
}

function pushActivity(leagueItem, type, text, ts) {
  leagueItem.activity = [
    { id: randomUUID(), ts, type, text },
    ...(leagueItem.activity || []),
  ].slice(0, 60);
}

function addActivityToPuts(leagueItem, type, text, ts, puts) {
  pushActivity(leagueItem, type, text, ts);
  leagueItem.activityUpdatedAt = ts;
  puts.push(leagueItem);
}

function teamName(teams, id) {
  return teams.find((t) => t.id === id)?.name || 'Unknown team';
}

function playerName(players, id) {
  return players.find((p) => p.id === id)?.name || 'Unknown player';
}

function matchResultText(match, teams) {
  const summary = matchSummaryFromGames(match.games);
  const home = teamName(teams, match.homeTeamId);
  const away = teamName(teams, match.awayTeamId);
  if (summary.winner === 'draw') return `${home} ${summary.homeGames}–${summary.awayGames} ${away} (draw)`;
  const winner = summary.winner === 'home' ? home : away;
  const loser = summary.winner === 'home' ? away : home;
  const wg = Math.max(summary.homeGames, summary.awayGames);
  const lg = Math.min(summary.homeGames, summary.awayGames);
  return `${winner} def. ${loser} ${wg}–${lg}`;
}

function assertUniqueTeamName(teams, name, exceptId = null) {
  const normalized = name.trim().toLowerCase();
  if (teams.some((t) => t.id !== exceptId && String(t.name).trim().toLowerCase() === normalized)) {
    throw new ApiError(409, `A team named "${name}" already exists.`);
  }
}

function assertPlayerPoolIntegrity(match, week, home, away) {
  const ppg = match._playersPerGame;
  for (let i = 0; i < match.games.length; i += 1) {
    const g = match.games[i];
    const homePool = new Set(effectiveRoster(home, week));
    const awayPool = new Set(effectiveRoster(away, week));
    for (const id of g.homePlayers || []) {
      if (!homePool.has(id)) throw new ApiError(400, `${home.name} cannot field that player in game ${i + 1} this week.`);
    }
    for (const id of g.awayPlayers || []) {
      if (!awayPool.has(id)) throw new ApiError(400, `${away.name} cannot field that player in game ${i + 1} this week.`);
    }
    if (ppg > 1) {
      if (new Set(g.homePlayers || []).size !== (g.homePlayers || []).length) throw new ApiError(400, `A home player is listed twice in game ${i + 1}.`);
      if (new Set(g.awayPlayers || []).size !== (g.awayPlayers || []).length) throw new ApiError(400, `An away player is listed twice in game ${i + 1}.`);
    }
  }
}

export function createApp({ store, adminPin, now = () => Date.now() }) {
  if (!store || typeof store.list !== 'function' || typeof store.put !== 'function' || typeof store.batch !== 'function') {
    throw new Error('createApp requires a store with list/put/delete/batch.');
  }
  if (!adminPin || String(adminPin).length < 4) throw new Error('An organizer PIN of at least 4 characters is required.');
  const pin = String(adminPin);
  const clock = typeof now === 'function' ? now : () => Date.now();

  async function statePayload(message, extra = {}) {
    const items = await store.list();
    return {
      statusCode: 200,
      body: { state: buildState(items, { isAdmin: true, storage: store.kind, now: clock() }), message, ...extra },
    };
  }

  // ── Handlers ──────────────────────────────────────────────────────────────

  async function saveLeague(body) {
    requireBody(body);
    const items = await store.list();
    const existing = findLeague(items);
    const weeksExisting = items.filter((i) => i.type === 'week');
    const teams = items.filter((i) => i.type === 'team');
    const matches = items.filter((i) => i.type === 'match');
    const normalized = validateLeague(body, existing ? { _weeks: weeksExisting, _matches: matches, _teams: teams } : null);
    const ts = clock();

    if (!existing) {
      const leagueItem = {
        type: 'league', sk: skFor.league, ...normalized,
        activity: [], createdAt: ts, updatedAt: ts,
      };
      pushActivity(leagueItem, 'league', `League created · ${normalized.name}`, ts);
      const puts = [leagueItem];
      for (let n = 1; n <= normalized.weeks; n += 1) {
        puts.push({
          type: 'week', sk: skFor.week(n), weekNumber: n,
          date: addDays(normalized.startDate, (n - 1) * 7),
          availability: {}, subs: [], scheduleSummary: null, createdAt: ts, updatedAt: ts,
        });
      }
      await store.batch(puts, []);
      return statePayload('League created. Add players and build your teams next.');
    }

    const updated = { ...existing, ...normalized, updatedAt: ts };
    pushActivity(updated, 'league', 'League settings updated', ts);
    const puts = [updated];
    const deletes = [];
    const weekByNumber = new Map(weeksExisting.map((w) => [w.weekNumber, w]));
    for (let n = 1; n <= normalized.weeks; n += 1) {
      const date = addDays(normalized.startDate, (n - 1) * 7);
      const w = weekByNumber.get(n);
      if (!w) {
        puts.push({
          type: 'week', sk: skFor.week(n), weekNumber: n, date,
          availability: {}, subs: [], scheduleSummary: null, createdAt: ts, updatedAt: ts,
        });
      } else if (w.date !== date) {
        puts.push({ ...w, date, updatedAt: ts });
      }
    }
    for (const w of weeksExisting) {
      if (w.weekNumber > normalized.weeks) deletes.push(w.sk);
    }
    await store.batch(puts, deletes);
    return statePayload('League settings saved.');
  }

  async function createPlayer(body) {
    requireBody(body);
    const normalized = validatePlayer(body);
    const items = await store.list();
    const league = requireLeague(items);
    const ts = clock();
    const id = randomUUID();
    const item = { type: 'player', sk: skFor.player(id), id, ...normalized, createdAt: ts, updatedAt: ts };
    const puts = [item];
    addActivityToPuts(league, 'player', `Added player · ${normalized.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${normalized.name} added to the player pool.`);
  }

  async function updatePlayer(id, body) {
    requireBody(body);
    const items = await store.list();
    requireLeague(items);
    const existing = items.find((i) => i.type === 'player' && i.id === id);
    if (!existing) throw new ApiError(404, 'Player not found.');
    const merged = {
      name: existing.name, dupr: existing.dupr, gender: existing.gender,
      email: existing.email, phone: existing.phone, notes: existing.notes,
      active: existing.active, ...body,
    };
    const normalized = validatePlayer(merged, existing);
    const ts = clock();
    const updated = { ...existing, ...normalized, updatedAt: ts };
    const league = findLeague(items);
    const puts = [updated];
    addActivityToPuts(league, 'player', `Updated player · ${normalized.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${normalized.name} updated.`);
  }

  async function deletePlayer(id) {
    const items = await store.list();
    requireLeague(items);
    const existing = items.find((i) => i.type === 'player' && i.id === id);
    if (!existing) throw new ApiError(404, 'Player not found.');
    const teams = items.filter((i) => i.type === 'team');
    const weeks = items.filter((i) => i.type === 'week');
    const matches = items.filter((i) => i.type === 'match');
    const onTeam = teams.find((t) => (t.roster || []).includes(id));
    const inSub = weeks.some((w) => (w.subs || []).some((s) => s.outPlayerId === id || s.inPlayerId === id));
    const inMatch = matches.some((m) => (m.games || []).some((g) => (g.homePlayers || []).includes(id) || (g.awayPlayers || []).includes(id)));
    if (onTeam || inSub || inMatch) {
      const where = onTeam ? `on ${onTeam.name}'s roster` : inSub ? 'assigned as a substitute' : 'in recorded match lineups';
      throw new ApiError(409, `${existing.name} is ${where}. Deactivate the player instead to keep their history.`);
    }
    const league = findLeague(items);
    const ts = clock();
    const puts = [];
    addActivityToPuts(league, 'player', `Removed player · ${existing.name}`, ts, puts);
    await store.batch(puts, [existing.sk]);
    return statePayload(`${existing.name} removed.`);
  }

  async function createTeam(body) {
    requireBody(body);
    const items = await store.list();
    const league = requireLeague(items);
    const teams = items.filter((i) => i.type === 'team');
    const normalized = validateTeam(body, null, teams.length);
    assertUniqueTeamName(teams, normalized.name);
    const ts = clock();
    const id = randomUUID();
    const item = {
      type: 'team', sk: skFor.team(id), id, name: normalized.name, color: normalized.color,
      active: normalized.active, captainId: null, roster: [], createdAt: ts, updatedAt: ts,
    };
    const puts = [item];
    addActivityToPuts(league, 'team', `Created team · ${normalized.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${normalized.name} created. Add players to the roster next.`);
  }

  async function updateTeam(id, body) {
    requireBody(body);
    const items = await store.list();
    requireLeague(items);
    const teams = items.filter((i) => i.type === 'team');
    const existing = teams.find((t) => t.id === id);
    if (!existing) throw new ApiError(404, 'Team not found.');
    const input = { name: existing.name, color: existing.color, active: existing.active, captainId: existing.captainId || null, ...body };
    const normalized = validateTeam(input, existing, teams.indexOf(existing));
    assertUniqueTeamName(teams, normalized.name, id);
    if (normalized.captainId && !(existing.roster || []).includes(normalized.captainId)) {
      throw new ApiError(400, 'The captain must be on the team roster.');
    }
    const ts = clock();
    const updated = { ...existing, ...normalized, updatedAt: ts };
    const league = findLeague(items);
    const puts = [updated];
    addActivityToPuts(league, 'team', `Updated team · ${normalized.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${normalized.name} updated.`);
  }

  async function deleteTeam(id) {
    const items = await store.list();
    requireLeague(items);
    const teams = items.filter((i) => i.type === 'team');
    const existing = teams.find((t) => t.id === id);
    if (!existing) throw new ApiError(404, 'Team not found.');
    const matches = items.filter((i) => i.type === 'match');
    const linked = matches.filter((m) => m.homeTeamId === id || m.awayTeamId === id);
    if (linked.length) {
      throw new ApiError(409, `${existing.name} has ${linked.length} scheduled or final match${linked.length > 1 ? 'es' : ''}. Remove those matches first.`);
    }
    const ts = clock();
    const weeks = items.filter((i) => i.type === 'week');
    const puts = [];
    for (const w of weeks) {
      if ((w.subs || []).some((s) => s.teamId === id)) {
        puts.push({ ...w, subs: w.subs.filter((s) => s.teamId !== id), updatedAt: ts });
      }
    }
    const league = findLeague(items);
    addActivityToPuts(league, 'team', `Deleted team · ${existing.name}`, ts, puts);
    const deletes = [existing.sk];
    await store.batch(puts, deletes);
    return statePayload(`${existing.name} deleted. Its players are free agents again.`);
  }

  async function addRosterPlayer(teamId, body) {
    requireBody(body);
    const playerId = String(body.playerId || '');
    if (!playerId) throw new ApiError(400, 'Choose a player to add.');
    const items = await store.list();
    const league = requireLeague(items);
    const teams = items.filter((i) => i.type === 'team');
    const team = teams.find((t) => t.id === teamId);
    if (!team) throw new ApiError(404, 'Team not found.');
    const player = items.find((i) => i.type === 'player' && i.id === playerId);
    if (!player) throw new ApiError(404, 'Player not found.');
    if (player.active === false) throw new ApiError(409, `${player.name} is inactive. Reactivate them before adding them to a team.`);
    const subWeek = items.find((i) => i.type === 'week' && (i.subs || []).some((s) => s.inPlayerId === playerId));
    if (subWeek) throw new ApiError(409, `${player.name} is substituting in Week ${subWeek.weekNumber}. Remove that sub before adding them to a roster.`);
    const other = teams.find((t) => (t.roster || []).includes(playerId));
    if (other) throw new ApiError(409, `${player.name} is already on ${other.name}. Remove them from that roster first.`);
    const roster = team.roster || [];
    if (roster.includes(playerId)) throw new ApiError(409, `${player.name} is already on ${team.name}.`);
    if (roster.length >= league.maxRosterSize) {
      throw new ApiError(409, `${team.name}'s roster is full (maximum ${league.maxRosterSize} players).`);
    }
    const ts = clock();
    const updated = { ...team, roster: [...roster, playerId], updatedAt: ts };
    const puts = [updated];
    addActivityToPuts(league, 'roster', `${player.name} joined ${team.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${player.name} added to ${team.name}.`);
  }

  async function removeRosterPlayer(teamId, playerId) {
    const items = await store.list();
    const league = requireLeague(items);
    const team = items.find((i) => i.type === 'team' && i.id === teamId);
    if (!team) throw new ApiError(404, 'Team not found.');
    if (!(team.roster || []).includes(playerId)) throw new ApiError(404, `${playerId} is not on this roster.`);
    const player = items.find((i) => i.type === 'player' && i.id === playerId);
    const ts = clock();
    const updatedTeam = {
      ...team, roster: team.roster.filter((p) => p !== playerId),
      captainId: team.captainId === playerId ? null : (team.captainId || null), updatedAt: ts,
    };
    const puts = [updatedTeam];
    for (const w of items.filter((i) => i.type === 'week')) {
      const subs = w.subs || [];
      if (subs.some((s) => s.teamId === teamId && s.outPlayerId === playerId)) {
        puts.push({ ...w, subs: subs.filter((s) => !(s.teamId === teamId && s.outPlayerId === playerId)), updatedAt: ts });
      }
    }
    addActivityToPuts(league, 'roster', `${player?.name || 'Player'} removed from ${team.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${player?.name || 'Player'} removed from ${team.name}.`);
  }

  function getWeek(items, n) {
    const num = Number(n);
    if (!Number.isInteger(num) || num < 1) throw new ApiError(400, 'Invalid week number.');
    const week = items.find((i) => i.type === 'week' && i.weekNumber === num);
    if (!week) throw new ApiError(404, `Week ${num} does not exist.`);
    return week;
  }

  function weekHasFinal(matches, weekNumber) {
    return matches.some((m) => m.weekNumber === weekNumber && m.status === 'final');
  }

  async function setAvailability(n, body) {
    requireBody(body);
    const playerId = String(body.playerId || '');
    if (!playerId) throw new ApiError(400, 'playerId is required.');
    if (typeof body.available !== 'boolean') throw new ApiError(400, 'available must be true or false.');
    const items = await store.list();
    requireLeague(items);
    const week = getWeek(items, n);
    const player = items.find((i) => i.type === 'player' && i.id === playerId);
    if (!player) throw new ApiError(404, 'Player not found.');
    const ts = clock();
    const updated = {
      ...week, availability: { ...(week.availability || {}), [playerId]: body.available }, updatedAt: ts,
    };
    await store.put(updated);
    return statePayload(`${player.name} marked ${body.available ? 'available' : 'unavailable'} for Week ${week.weekNumber}.`);
  }

  async function addSub(n, body) {
    requireBody(body);
    const teamId = String(body.teamId || '');
    const outPlayerId = String(body.outPlayerId || '');
    const inPlayerId = String(body.inPlayerId || '');
    if (!teamId || !outPlayerId || !inPlayerId) throw new ApiError(400, 'Team, player out, and substitute are required.');
    const items = await store.list();
    const league = requireLeague(items);
    const week = getWeek(items, n);
    const matches = items.filter((i) => i.type === 'match');
    if (weekHasFinal(matches, week.weekNumber)) {
      throw new ApiError(409, `Week ${week.weekNumber} already has final results. Reopen them before changing substitutes.`);
    }
    const teams = items.filter((i) => i.type === 'team');
    const team = teams.find((t) => t.id === teamId);
    if (!team) throw new ApiError(404, 'Team not found.');
    if (team.active === false) throw new ApiError(409, `${team.name} is inactive.`);
    if (league.maxSubsPerWeek === 0) throw new ApiError(409, 'This league does not allow weekly substitutes.');
    if (!(team.roster || []).includes(outPlayerId)) throw new ApiError(400, 'The player being replaced must be on the team roster.');
    if (outPlayerId === inPlayerId) throw new ApiError(400, 'A player cannot substitute for themselves.');
    const incoming = items.find((i) => i.type === 'player' && i.id === inPlayerId);
    if (!incoming) throw new ApiError(404, 'Substitute player not found.');
    if (incoming.active === false) throw new ApiError(409, `${incoming.name} is inactive and cannot substitute.`);
    const rostered = teams.find((t) => (t.roster || []).includes(inPlayerId));
    if (rostered) {
      throw new ApiError(409, `${incoming.name} is rostered on ${rostered.name}. Subs must come from the free-agent pool.`);
    }
    const subs = week.subs || [];
    if (subs.some((s) => s.teamId === teamId && s.outPlayerId === outPlayerId)) {
      throw new ApiError(409, `${playerName(items, outPlayerId)} already has a substitute in Week ${week.weekNumber}. Remove that sub first.`);
    }
    if (subs.some((s) => s.inPlayerId === inPlayerId)) {
      throw new ApiError(409, `${incoming.name} is already substituting for another team in Week ${week.weekNumber}.`);
    }
    if (subs.filter((s) => s.teamId === teamId).length >= league.maxSubsPerWeek) {
      throw new ApiError(409, `${team.name} already used the maximum of ${league.maxSubsPerWeek} sub${league.maxSubsPerWeek > 1 ? 's' : ''} for Week ${week.weekNumber}.`);
    }
    const ts = clock();
    const sub = { id: randomUUID(), teamId, outPlayerId, inPlayerId, createdAt: ts };
    const updatedWeek = { ...week, subs: [...subs, sub], updatedAt: ts };
    const outName = playerName(items, outPlayerId);
    const puts = [updatedWeek];
    addActivityToPuts(league, 'sub', `Sub · Week ${week.weekNumber}: ${incoming.name} in for ${outName} (${team.name})`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${incoming.name} will sub for ${outName} on ${team.name} in Week ${week.weekNumber}.`);
  }

  async function removeSub(n, subId) {
    const items = await store.list();
    requireLeague(items);
    const week = getWeek(items, n);
    const matches = items.filter((i) => i.type === 'match');
    if (weekHasFinal(matches, week.weekNumber)) {
      throw new ApiError(409, `Week ${week.weekNumber} already has final results. Reopen them before changing substitutes.`);
    }
    const sub = (week.subs || []).find((s) => s.id === subId);
    if (!sub) throw new ApiError(404, 'Substitution not found.');
    const league = findLeague(items);
    const ts = clock();
    const updated = { ...week, subs: week.subs.filter((s) => s.id !== subId), updatedAt: ts };
    const text = `Sub removed · Week ${week.weekNumber}: ${playerName(items, sub.inPlayerId)} no longer replaces ${playerName(items, sub.outPlayerId)}`;
    const puts = [updated];
    addActivityToPuts(league, 'sub', text, ts, puts);
    await store.batch(puts, []);
    return statePayload('Substitution removed.');
  }

  async function runAutoSchedule(weekNumbersInput) {
    const items = await store.list();
    const league = requireLeague(items);
    const weeks = items.filter((i) => i.type === 'week').sort((a, b) => a.weekNumber - b.weekNumber);
    const matches = items.filter((i) => i.type === 'match');
    const teams = items.filter((i) => i.type === 'team');
    const players = items.filter((i) => i.type === 'player');
    if (!teams.some((t) => t.active !== false)) throw new ApiError(409, 'Add at least one active team before auto-scheduling.');

    let numbers;
    if (Array.isArray(weekNumbersInput) && weekNumbersInput.length) {
      numbers = [...new Set(weekNumbersInput.map((x) => Number(x)))].sort((a, b) => a - b);
      for (const n of numbers) {
        if (!Number.isInteger(n) || !weeks.some((w) => w.weekNumber === n)) throw new ApiError(400, `Week ${n} does not exist.`);
      }
    } else {
      numbers = weeks.filter((w) => !weekHasFinal(matches, w.weekNumber)).map((w) => w.weekNumber);
    }
    if (!numbers.length) throw new ApiError(409, 'Every week already has final results. Nothing left to schedule.');
    const numbersSet = new Set(numbers);
    for (const n of numbers) {
      if (weekHasFinal(matches, n)) {
        throw new ApiError(409, `Week ${n} already has final results. Reopen and remove those results before auto-scheduling it again.`);
      }
    }

    const ts = clock();
    // Existing matches outside the regenerated weeks count as history so rematches and
    // home/away balance stay sensible; later regenerated weeks see earlier new fixtures.
    const history = matches.filter((m) => !numbersSet.has(m.weekNumber))
      .map((m) => ({ weekNumber: m.weekNumber, homeTeamId: m.homeTeamId, awayTeamId: m.awayTeamId }));
    const weekByNumber = new Map(weeks.map((w) => [w.weekNumber, w]));
    const puts = [];
    const deletes = [];
    let totalMatches = 0;
    let totalRounds = 0;

    for (const n of numbers) {
      const week = weekByNumber.get(n);
      const { planned, summary } = planWeekSchedule({
        league: cleanLeagueOut(league), teams, players, week: { ...week, availability: week.availability || {}, subs: week.subs || [] },
        historyMatches: history,
      });
      summary.generatedAt = ts;
      for (const old of matches.filter((m) => m.weekNumber === n && m.status !== 'final')) deletes.push(old.sk);
      for (const p of planned) {
        const id = randomUUID();
        puts.push({
          type: 'match', sk: skFor.match(n, id), id, weekNumber: n, round: p.round, court: p.court, time: p.time,
          homeTeamId: p.homeTeamId, awayTeamId: p.awayTeamId, status: 'scheduled', games: [],
          createdAt: ts, updatedAt: ts, finalizedAt: null,
        });
        history.push({ weekNumber: n, homeTeamId: p.homeTeamId, awayTeamId: p.awayTeamId });
      }
      puts.push({ ...week, scheduleSummary: summary, updatedAt: ts });
      totalMatches += planned.length;
      totalRounds += summary.roundsUsed;
    }

    const label = numbers.length === 1 ? `Week ${numbers[0]}` : `${numbers.length} weeks`;
    const across = totalRounds ? ` across ${totalRounds} round${totalRounds === 1 ? '' : 's'}` : '';
    addActivityToPuts(league, 'schedule', `Auto-scheduled ${label} · ${totalMatches} match${totalMatches === 1 ? '' : 'es'}${across}`, ts, puts);
    await store.batch(puts, deletes);
    const msg = numbers.length === 1
      ? `Week ${numbers[0]} auto-scheduled: ${totalMatches} match${totalMatches === 1 ? '' : 'es'}${across}.`
      : `Auto-scheduled ${numbers.length} weeks with ${totalMatches} match${totalMatches === 1 ? '' : 'es'}${across}.`;
    return statePayload(msg, { scheduledWeeks: numbers });
  }

  async function addMatch(n, body) {
    requireBody(body);
    const homeTeamId = String(body.homeTeamId || '');
    const awayTeamId = String(body.awayTeamId || '');
    const court = String(body.court || '').trim();
    const time = String(body.time || '').trim();
    if (!homeTeamId || !awayTeamId) throw new ApiError(400, 'Choose both teams.');
    if (homeTeamId === awayTeamId) throw new ApiError(400, 'A team cannot play itself.');
    const items = await store.list();
    const league = requireLeague(items);
    const week = getWeek(items, n);
    const teams = items.filter((i) => i.type === 'team');
    const home = teams.find((t) => t.id === homeTeamId);
    const away = teams.find((t) => t.id === awayTeamId);
    if (!home || !away) throw new ApiError(404, 'One of the teams was not found.');
    if (home.active === false || away.active === false) throw new ApiError(409, 'Inactive teams cannot be scheduled.');
    if (!league.courts.includes(court)) throw new ApiError(400, 'Choose one of the league courts.');
    if (!league.timeSlots.includes(time)) throw new ApiError(400, 'Choose one of the league start times.');
    const matches = items.filter((i) => i.type === 'match');
    if (matches.some((m) => m.weekNumber === week.weekNumber && m.court === court && m.time === time)) {
      throw new ApiError(409, `${court} at ${time} already has a match in Week ${week.weekNumber}.`);
    }
    const conflictTeam = matches.find((m) => m.weekNumber === week.weekNumber &&
      [m.homeTeamId, m.awayTeamId].some((id) => id === homeTeamId || id === awayTeamId));
    if (conflictTeam) {
      const busyId = [conflictTeam.homeTeamId, conflictTeam.awayTeamId].find((id) => id === homeTeamId || id === awayTeamId);
      throw new ApiError(409, `${teamName(teams, busyId)} already plays in Week ${week.weekNumber}. Each team plays once per league night.`);
    }
    const ts = clock();
    const id = randomUUID();
    const sortedTimes = [...league.timeSlots].sort();
    const item = {
      type: 'match', sk: skFor.match(week.weekNumber, id), id, weekNumber: week.weekNumber,
      round: sortedTimes.indexOf(time) + 1, court, time, homeTeamId, awayTeamId, status: 'scheduled', games: [],
      createdAt: ts, updatedAt: ts, finalizedAt: null,
    };
    const puts = [item];
    if (week.scheduleSummary) puts.push({ ...week, scheduleSummary: null, updatedAt: ts });
    const leagueItem = findLeague(items);
    addActivityToPuts(leagueItem, 'schedule', `Added match · Week ${week.weekNumber}: ${home.name} vs ${away.name}`, ts, puts);
    await store.batch(puts, []);
    return statePayload(`${home.name} vs ${away.name} added to Week ${week.weekNumber}.`);
  }

  function findMatch(items, id) {
    const match = items.find((i) => i.type === 'match' && i.id === id);
    if (!match) throw new ApiError(404, 'Match not found.');
    return match;
  }

  async function putMatch(id, body) {
    requireBody(body);
    const status = String(body.status || 'scheduled');
    if (status !== 'final' && status !== 'scheduled') throw new ApiError(400, 'Status must be scheduled or final.');
    const items = await store.list();
    const leagueItem = requireLeague(items);
    const league = cleanLeagueOut(leagueItem);
    const match = findMatch(items, id);
    const week = items.find((i) => i.type === 'week' && i.weekNumber === match.weekNumber);
    if (!week) throw new ApiError(409, `Week ${match.weekNumber} no longer exists for this match.`);
    const teams = items.filter((i) => i.type === 'team');
    const players = items.filter((i) => i.type === 'player');
    const home = teams.find((t) => t.id === match.homeTeamId);
    const away = teams.find((t) => t.id === match.awayTeamId);
    if (!home || !away) throw new ApiError(409, 'One of the teams for this match no longer exists.');
    const games = sanitizeGamesInput(body.games);
    if (games.length > league.gamesPerMatch) {
      throw new ApiError(400, `This league plays ${league.gamesPerMatch} game${league.gamesPerMatch > 1 ? 's' : ''} per team each week.`);
    }
    // Lineups must always come from the two weekly rosters. Drafts may be partial.
    assertPlayerPoolIntegrity({
      games: games.map((g) => ({ ...g, homePlayers: g.homePlayers.filter(Boolean), awayPlayers: g.awayPlayers.filter(Boolean) })),
      _playersPerGame: playersPerGameFor(league.gameType),
    }, week, home, away);
    const ts = clock();
    const wasFinal = match.status === 'final';
    const puts = [];

    if (status === 'final') {
      const problem = validateFinalMatch(league, { ...match, games }, week, teams, new Map(players.map((p) => [p.id, p])));
      if (problem) throw new ApiError(400, `Cannot finalize the match. ${problem}`);
      const updated = { ...match, games, status: 'final', updatedAt: ts, finalizedAt: ts };
      puts.push(updated);
      const resultText = matchResultText(updated, teams);
      const leaguePutCopy = { ...leagueItem };
      pushActivity(leaguePutCopy, 'result', `${wasFinal ? 'Score updated' : 'Final'} · Week ${match.weekNumber}: ${resultText}`, ts);
      puts.push(leaguePutCopy);
      await store.batch(puts, []);
      return statePayload(`${wasFinal ? 'Score updated' : 'Match finalized'}: ${resultText}.`);
    }

    // Saving a draft. If this match was final, this retracts the result until finalized again.
    const updated = { ...match, games, status: 'scheduled', updatedAt: ts, finalizedAt: null };
    puts.push(updated);
    if (wasFinal) {
      const leaguePutCopy = { ...leagueItem };
      pushActivity(leaguePutCopy, 'result', `Reopened · Week ${match.weekNumber}: ${teamName(teams, match.homeTeamId)} vs ${teamName(teams, match.awayTeamId)}`, ts);
      puts.push(leaguePutCopy);
    }
    await store.batch(puts, []);
    return statePayload(wasFinal
      ? `Match reopened. ${home.name} vs ${away.name} is back on the schedule until re-finalized.`
      : 'Draft saved. Finalize the match when every game is complete.');
  }

  async function reopenMatch(id) {
    const items = await store.list();
    requireLeague(items);
    const match = findMatch(items, id);
    if (match.status !== 'final') return statePayload('Match is already open for scoring.');
    const teams = items.filter((i) => i.type === 'team');
    const ts = clock();
    const updated = { ...match, status: 'scheduled', games: [], finalizedAt: null, updatedAt: ts };
    const leaguePutCopy = { ...findLeague(items) };
    pushActivity(leaguePutCopy, 'result', `Reopened · Week ${match.weekNumber}: ${teamName(teams, match.homeTeamId)} vs ${teamName(teams, match.awayTeamId)}`, ts);
    await store.batch([updated, leaguePutCopy], []);
    return statePayload(`Match reopened. Enter or edit the scores, then finalize it again.`);
  }

  async function deleteMatch(id) {
    const items = await store.list();
    requireLeague(items);
    const match = findMatch(items, id);
    if (match.status === 'final') throw new ApiError(409, 'Final results cannot be deleted. Reopen the match first.');
    const teams = items.filter((i) => i.type === 'team');
    const ts = clock();
    const puts = [];
    const week = items.find((i) => i.type === 'week' && i.weekNumber === match.weekNumber);
    if (week?.scheduleSummary) puts.push({ ...week, scheduleSummary: null, updatedAt: ts });
    const leaguePutCopy = { ...findLeague(items) };
    pushActivity(leaguePutCopy, 'schedule', `Removed match · Week ${match.weekNumber}: ${teamName(teams, match.homeTeamId)} vs ${teamName(teams, match.awayTeamId)}`, ts);
    puts.push(leaguePutCopy);
    await store.batch(puts, [match.sk]);
    return statePayload('Match removed from the schedule.');
  }

  // ── Router ────────────────────────────────────────────────────────────────

  async function route({ method, relativePath, headers, body }) {
    const rawSegments = relativePath.split('/').filter(Boolean);
    const segments = rawSegments.map((s) => {
      try { return decodeURIComponent(s); } catch { throw new ApiError(400, 'Malformed URL.'); }
    });
    const parts = segments.map((s) => s.toLowerCase());
    const admin = safeEqual(headers['x-admin-pin'], pin);
    const n = parts.length;

    if (method === 'GET' && parts[0] === 'health' && n === 1) {
      return { statusCode: 200, body: { ok: true, storage: store.kind, time: clock() } };
    }
    if (method === 'POST' && parts[0] === 'auth' && n === 1) {
      if (!admin) throw new ApiError(401, 'Incorrect organizer PIN.');
      return { statusCode: 200, body: { ok: true } };
    }
    if (method === 'GET' && parts[0] === 'bootstrap' && n === 1) {
      const items = await store.list();
      return { statusCode: 200, body: buildState(items, { isAdmin: admin, storage: store.kind, now: clock() }) };
    }

    // Everything below changes league data and requires the organizer PIN.
    if (!admin) throw new ApiError(401, 'Organizer access required. Enter the PIN to make changes.');
    requireBodyIfNeeded(method, body);

    if (parts[0] === 'league' && n === 1) {
      if (method === 'PUT') return saveLeague(body);
      throw new ApiError(405, 'Method not allowed.');
    }
    if (parts[0] === 'players') {
      if (n === 1 && method === 'POST') return createPlayer(body);
      if (n === 2 && method === 'PUT') return updatePlayer(segments[1], body);
      if (n === 2 && method === 'DELETE') return deletePlayer(segments[1]);
    }
    if (parts[0] === 'teams') {
      if (n === 1 && method === 'POST') return createTeam(body);
      if (n === 2 && method === 'PUT') return updateTeam(segments[1], body);
      if (n === 2 && method === 'DELETE') return deleteTeam(segments[1]);
      if (n === 3 && segments[2].toLowerCase() === 'roster' && method === 'POST') return addRosterPlayer(segments[1], body);
      if (n === 4 && segments[2].toLowerCase() === 'roster' && method === 'DELETE') return removeRosterPlayer(segments[1], segments[3]);
    }
    if (parts[0] === 'weeks' && n >= 3) {
      const weekNumber = Number(segments[1]);
      if (!Number.isInteger(weekNumber) || weekNumber < 1) throw new ApiError(400, 'Invalid week number.');
      if (parts[2] === 'availability' && n === 3 && method === 'PATCH') return setAvailability(weekNumber, body);
      if (parts[2] === 'subs' && n === 3 && method === 'POST') return addSub(weekNumber, body);
      if (parts[2] === 'subs' && n === 4 && method === 'DELETE') return removeSub(weekNumber, segments[3]);
      if (parts[2] === 'auto-schedule' && n === 3 && method === 'POST') return runAutoSchedule([weekNumber]);
      if (parts[2] === 'matches' && n === 3 && method === 'POST') return addMatch(weekNumber, body);
    }
    if (parts[0] === 'schedule' && parts[1] === 'auto' && n === 2 && method === 'POST') {
      return runAutoSchedule(Array.isArray(body?.weekNumbers) ? body.weekNumbers : null);
    }
    if (parts[0] === 'matches' && n >= 2) {
      if (n === 2 && method === 'PUT') return putMatch(segments[1], body);
      if (n === 2 && method === 'DELETE') return deleteMatch(segments[1]);
      if (n === 3 && parts[2] === 'reopen' && method === 'POST') return reopenMatch(segments[1]);
    }
    throw new ApiError(404, 'Not found.');
  }

  function requireBodyIfNeeded(method, body) {
    if (['POST', 'PUT', 'PATCH'].includes(method) && body !== undefined && body !== null && !isPlainObject(body)) {
      throw new ApiError(400, 'Request body must be a JSON object.');
    }
  }

  async function handle(input = {}) {
    const method = String(input.method || 'GET').toUpperCase();
    let path = String(input.path || '/');
    if (input.rawPath) path = String(input.rawPath);
    // Accept both /api/... (local server + baked config) and bare /... (direct Function URL use).
    let relativePath = path.replace(/^\/api(?=\/|$)/i, '') || '/';
    if (!relativePath.startsWith('/')) relativePath = `/${relativePath}`;
    const headers = lowerHeaders(input.headers || {});
    if (method === 'OPTIONS') return { statusCode: 204, headers: {}, body: '' };
    try {
      let body = input.body;
      if (typeof body === 'string') {
        if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new ApiError(413, 'Request body is too large.');
        if (body.trim() === '') body = undefined;
        else {
          try { body = JSON.parse(body); } catch { throw new ApiError(400, 'Request body must be valid JSON.'); }
        }
      }
      if (['POST', 'PUT', 'PATCH'].includes(method) && body === undefined) body = {};
      const out = await route({ method, relativePath, headers, body });
      return {
        statusCode: out.statusCode,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        body: out.statusCode === 204 ? '' : JSON.stringify(out.body),
      };
    } catch (err) {
      if (err instanceof ApiError) {
        return jsonResponse(err.status, { error: errorCode(err.status), message: err.message });
      }
      console.error('[api] unhandled error:', err);
      return jsonResponse(500, { error: 'server_error', message: 'Something went wrong on the server. Please try again.' });
    }
  }

  return { handle };
}

export const appInternals = { skFor, safeEqual, MAX_BODY_BYTES };
