import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../lambda/app.mjs';
import { FileStore } from '../scripts/file-store.mjs';

const PIN = 'test-pin-2468';

async function makeClient() {
  const dir = await mkdtemp(join(tmpdir(), 'dinkleague-test-'));
  const store = new FileStore(join(dir, 'league.json'));
  let tick = 1_800_000_000_000;
  const app = createApp({ store, adminPin: PIN, now: () => (tick += 1000) });
  async function api(method, path, { body, pin = PIN, headers = {} } = {}) {
    const res = await app.handle({
      method, rawPath: `/api${path}`,
      headers: { ...(pin ? { 'x-admin-pin': pin } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    if (res.body) { try { json = JSON.parse(res.body); } catch { json = res.body; } }
    return { status: res.statusCode, body: json };
  }
  async function cleanup() { await rm(dir, { recursive: true, force: true }); }
  return { api, cleanup, store, app, dir };
}

const leagueBody = {
  name: 'Test Thursday League', season: 'Winter 2027', venue: 'Community Center',
  startDate: '2027-01-07', weeks: 3,
  gameType: 'doubles', gamesPerMatch: 3, pointsToWin: 11, winBy: 2, scoringType: 'side-out',
  winPoints: 2, drawPoints: 1, lossPoints: 0,
  minRosterSize: 3, maxRosterSize: 5, minAvailablePerTeam: 2, maxSubsPerWeek: 2,
  courts: ['Court 1', 'Court 2'], timeSlots: ['19:00', '18:00'],
};

const names = [
  'Ava Stone', 'Ben Ortiz', 'Cara Lin', 'Drew Patel',
  'Eli Brooks', 'Faye Kim', 'Gus Hall', 'Hana Sato',
  'Ivy Chen', 'Jax Reed', 'Kim Flores', 'Leo Grant',
  'Mia Court', 'Zoe Sub', 'Zane Free',
];

function lineupGames(roster, opponentRoster, homeWins) {
  const pick = (arr, offset) => [arr[offset % arr.length], arr[(offset + 1) % arr.length]];
  const scores = homeWins ? [[11, 7], [8, 11], [11, 9]] : [[7, 11], [11, 8], [9, 11]];
  return [0, 1, 2].map((i) => ({
    homePlayers: pick(roster, i), awayPlayers: pick(opponentRoster, i),
    homeScore: scores[i][0], awayScore: scores[i][1],
  }));
}

test('end-to-end league API: setup, rosters, subs, auto-schedule, scoring and standings', async (t) => {
  const { api, cleanup } = await makeClient();
  t.after(cleanup);

  // Empty bootstrap and auth.
  let r = await api('GET', '/bootstrap', { pin: null });
  assert.equal(r.status, 200);
  assert.equal(r.body.league, null);
  assert.equal(r.body.meta.isAdmin, false);
  r = await api('POST', '/auth', { pin: 'wrong' });
  assert.equal(r.status, 401);
  assert.match(r.body.message, /Incorrect organizer PIN/);
  r = await api('POST', '/auth');
  assert.equal(r.status, 200);
  r = await api('PUT', '/league', { body: leagueBody, pin: null });
  assert.equal(r.status, 401);
  r = await api('GET', '/health', { pin: null });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.storage, 'file');

  // League setup builds all weeks with dates.
  r = await api('PUT', '/league', { body: leagueBody });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state.league.name, leagueBody.name);
  assert.deepEqual(r.body.state.weeks.map((w) => w.date), ['2027-01-07', '2027-01-14', '2027-01-21']);
  assert.deepEqual(r.body.state.league.timeSlots, ['18:00', '19:00']);
  assert.equal(r.body.state.league.playersPerGame, 2);
  assert.equal(r.body.state.activity[0].type, 'league');

  // Validation errors come back as 400s with useful messages.
  r = await api('PUT', '/league', { body: { ...leagueBody, minAvailablePerTeam: 1 } });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /between 2 and 30/);

  // Players.
  const players = [];
  for (let i = 0; i < names.length; i += 1) {
    r = await api('POST', '/players', {
      body: {
        name: names[i], dupr: 3 + (i % 5) * 0.25,
        gender: ['F', 'M', 'X'][i % 3], email: `p${i}@example.com`, phone: i === 0 ? '555-0100' : '',
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    players.push(r.body.state.players.find((p) => p.name === names[i]));
  }
  assert.equal(players.length, 15);
  assert.equal((await api('GET', '/bootstrap', { pin: null })).body.players[0].email, undefined);
  assert.equal((await api('GET', '/bootstrap')).body.players[0].email.endsWith('@example.com'), true);

  // Teams and rosters (A and B have 4, C and D have 3).
  const rosterSpecs = [
    ['Alpha Acers', [0, 1, 2, 3]],
    ['Bravo Baseliners', [4, 5, 6]],
    ['Charlie Dinks', [7, 8, 9]],
    ['Delta Drop Shots', [10, 11, 12]],
  ];
  const teams = [];
  for (let i = 0; i < rosterSpecs.length; i += 1) {
    const [name, indexes] = rosterSpecs[i];
    r = await api('POST', '/teams', { body: { name, color: ['#0E7A6B', '#2563EB', '#E4572E', '#8B5CF6'][i] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const team = r.body.state.teams.find((tm) => tm.name === name);
    for (const index of indexes) {
      r = await api('POST', `/teams/${team.id}/roster`, { body: { playerId: players[index].id } });
      assert.equal(r.status, 200, `${names[index]} -> ${name}: ${JSON.stringify(r.body)}`);
    }
    teams.push(r.body.state.teams.find((tm) => tm.id === team.id));
  }
  assert.equal((await api('POST', '/teams', { body: { name: 'alpha acers' } })).status, 409);
  r = await api('POST', '/teams', { body: { name: 'Echo', color: 'not-a-color' } });
  assert.equal(r.status, 200);
  assert.match(r.body.state.teams.find((tm) => tm.name === 'Echo').color, /^#[0-9A-F]{6}$/);
  const echo = r.body.state.teams.find((tm) => tm.name === 'Echo');
  assert.equal((await api('DELETE', `/teams/${echo.id}`)).status, 200);
  // A player already on a roster cannot join another team, and full rosters are enforced later.
  r = await api('POST', `/teams/${teams[0].id}/roster`, { body: { playerId: players[4].id } });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /already on Bravo/);
  // Captain must be on the roster.
  r = await api('PUT', `/teams/${teams[0].id}`, { body: { captainId: players[4].id } });
  assert.equal(r.status, 400);
  r = await api('PUT', `/teams/${teams[0].id}`, { body: { captainId: players[0].id, name: 'Alpha Acers', color: '#0E7A6B' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.teams.find((tm) => tm.id === teams[0].id).captainId, players[0].id);

  // Week 1 auto-schedule: 4 eligible teams, 4 slots -> 2 matches, all 4 teams play.
  r = await api('POST', '/weeks/1/auto-schedule', { body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let state = r.body.state;
  let w1Matches = state.matches.filter((m) => m.weekNumber === 1);
  assert.equal(w1Matches.length, 2);
  assert.deepEqual(w1Matches.map((m) => `${m.time} ${m.court}`).sort(), ['18:00 Court 1', '18:00 Court 2'].sort());
  assert.ok(w1Matches.every((m) => m.round === 1), 'both week 1 matches are in Round 1');
  const w1Teams = w1Matches.flatMap((m) => [m.homeTeamId, m.awayTeamId]);
  assert.equal(new Set(w1Teams).size, 4);
  assert.equal(state.weeks[0].scheduleSummary.matchCount, 2);
  assert.equal(state.weeks[0].scheduleSummary.roundsUsed, 1);
  assert.equal(state.weeks[0].scheduleSummary.ineligible.length, 0);

  // Re-running replaces scheduled matches (still 2, no duplicates).
  r = await api('POST', '/weeks/1/auto-schedule', { body: {} });
  const w1State = r.body.state;
  w1Matches = w1State.matches.filter((m) => m.weekNumber === 1);
  assert.equal(w1Matches.length, 2);

  // Finalize week 1 with invalid inputs first, then properly.
  const m1 = w1Matches[0];
  const m2 = w1Matches[1];
  const rosterOf = (id) => w1State.teams.find((tm) => tm.id === id).roster;
  r = await api('PUT', `/matches/${m1.id}`, { body: { status: 'final', games: lineupGames(rosterOf(m1.homeTeamId), rosterOf(m1.awayTeamId), true).slice(0, 2) } });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Record all 3 games/);
  const badGames = lineupGames(rosterOf(m1.homeTeamId), rosterOf(m1.awayTeamId), true);
  badGames[1].homeScore = 11; badGames[1].awayScore = 10;
  r = await api('PUT', `/matches/${m1.id}`, { body: { status: 'final', games: badGames } });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Game 2: Winner must win by at least 2/);
  const badPlayers = lineupGames(rosterOf(m1.homeTeamId), rosterOf(m1.awayTeamId), true);
  badPlayers[0].homePlayers = [players[13].id, players[0].id];
  r = await api('PUT', `/matches/${m1.id}`, { body: { status: 'final', games: badPlayers } });
  assert.equal(r.status, 400, 'a free agent cannot appear unless subbed in');

  // Draft save is allowed with partial games and keeps status scheduled.
  const good1 = lineupGames(rosterOf(m1.homeTeamId), rosterOf(m1.awayTeamId), true);
  r = await api('PUT', `/matches/${m1.id}`, { body: { status: 'scheduled', games: good1.slice(0, 1) } });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.matches.find((m) => m.id === m1.id).status, 'scheduled');
  assert.equal(r.body.state.matches.find((m) => m.id === m1.id).games.length, 1);
  r = await api('PUT', `/matches/${m1.id}`, { body: { status: 'final', games: good1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state.matches.find((m) => m.id === m1.id).status, 'final');
  assert.match(r.body.message, /Match finalized/);
  r = await api('PUT', `/matches/${m2.id}`, { body: { status: 'final', games: lineupGames(rosterOf(m2.homeTeamId), rosterOf(m2.awayTeamId), false) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  state = r.body.state;
  assert.equal(state.standings.finalsCount, 2);
  const topTeams = state.standings.teams.slice(0, 2);
  assert.ok(topTeams.every((tm) => tm.points === 2 && tm.wins === 1 && tm.played === 1));
  assert.equal(state.standings.teams.length, 4);
  assert.equal(state.standings.players.length, 15);
  assert.ok(state.standings.players.some((p) => p.gamesPlayed > 0 && p.wins > 0));
  assert.ok(state.activity.some((a) => a.type === 'result'));

  // Availability and substitutions for week 2.
  // Alpha: A1, A2, A3 unavailable; A4 available. Sub Zoe (free agent) replaces A2 -> 2 available (A4 + Zoe).
  for (const idx of [0, 1, 2]) {
    r = await api('PATCH', '/weeks/2/availability', { body: { playerId: players[idx].id, available: false } });
    assert.equal(r.status, 200);
  }
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[0].id, outPlayerId: players[1].id, inPlayerId: players[13].id } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const subId = r.body.state.weeks[1].subs[0].id;
  assert.equal(r.body.state.weeks[2].subs.length, 0, 'sub applies only to week 2');
  // Rules: rostered players can't sub; same player can't sub twice; same out player can't get two subs.
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[1].id, outPlayerId: players[4].id, inPlayerId: players[14].id } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[2].id, outPlayerId: players[8].id, inPlayerId: players[13].id } });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /already substituting/);
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[1].id, outPlayerId: players[4].id, inPlayerId: players[4].id } });
  assert.equal(r.status, 400);
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[0].id, outPlayerId: players[1].id, inPlayerId: players[3].id } });
  // A3 is rostered on Alpha, and also already has D4? whichever error, it must be rejected.
  assert.equal(r.status, 409);
  // Zoe has an active sub, so she cannot be signed permanently until it is removed.
  r = await api('POST', `/teams/${teams[1].id}/roster`, { body: { playerId: players[13].id } });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /substituting in Week 2/);

  // Week 3: Charlie only has one available player and no sub -> ineligible.
  for (const idx of [8, 9]) {
    r = await api('PATCH', '/weeks/3/availability', { body: { playerId: players[idx].id, available: false } });
    assert.equal(r.status, 200);
  }

  // Auto-schedule weeks 2 and 3 in one call. History from week 1 finals prevents rematches in week 2.
  r = await api('POST', '/schedule/auto', { body: { weekNumbers: [2, 3] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  state = r.body.state;
  const w2 = state.matches.filter((m) => m.weekNumber === 2);
  const w3 = state.matches.filter((m) => m.weekNumber === 3);
  assert.equal(w2.length, 2, 'all four teams eligible in week 2 thanks to two subs');
  assert.equal(w3.length, 1, 'three eligible teams in week 3 with two slots -> one match and a bye');
  assert.equal(state.weeks[2].scheduleSummary.ineligible.length, 1);
  assert.equal(state.weeks[2].scheduleSummary.ineligible[0].teamId, teams[2].id);
  assert.match(state.weeks[2].scheduleSummary.ineligible[0].reason, /Only 1 available/);
  assert.equal(state.weeks[2].scheduleSummary.sitOuts.length, 1);
  // No week 2 pairing repeats a week 1 pairing.
  const pairOf = (m) => [m.homeTeamId, m.awayTeamId].sort().join('|');
  const w1Pairs = new Set(w1Matches.map(pairOf));
  assert.ok(w2.every((m) => !w1Pairs.has(pairOf(m))), 'week 2 avoids week 1 rematches');

  // Alpha's week 2 draft lineup may use sub Zoe but not unavailable A1.
  const alphaMatch = w2.find((m) => m.homeTeamId === teams[0].id || m.awayTeamId === teams[0].id);
  const alphaHome = alphaMatch.homeTeamId === teams[0].id;
  const week2 = state.weeks[1];
  const alphaSide = alphaHome ? 'homePlayers' : 'awayPlayers';
  const otherTeamId = alphaHome ? alphaMatch.awayTeamId : alphaMatch.homeTeamId;
  const otherSubs = (week2.subs || []).filter((s) => s.teamId === otherTeamId);
  const otherOut = new Set(otherSubs.map((s) => s.outPlayerId));
  const otherRoster = [...rosterOf(otherTeamId).filter((id) => !otherOut.has(id)), ...otherSubs.map((s) => s.inPlayerId)];
  const draft = [0, 1, 2].map(() => {
    const g = {
      homePlayers: [], awayPlayers: [],
      homeScore: alphaHome ? 11 : 5, awayScore: alphaHome ? 5 : 11,
    };
    const alphaLine = [players[3].id, players[13].id];
    const otherLine = [otherRoster[0], otherRoster[1]];
    g[alphaSide] = alphaLine;
    g[alphaHome ? 'awayPlayers' : 'homePlayers'] = otherLine;
    return g;
  });
  r = await api('PUT', `/matches/${alphaMatch.id}`, { body: { status: 'final', games: draft } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state.standings.players.find((p) => p.playerId === players[13].id).wins, 3);
  // Unavailable A1 did not appear, but could be rejected if used.
  const withUnavailable = JSON.parse(JSON.stringify(draft));
  withUnavailable[0][alphaSide] = [players[0].id, players[13].id];
  r = await api('PUT', `/matches/${alphaMatch.id}`, { body: { status: 'final', games: withUnavailable } });
  // A1 is still on the effective roster (just marked out), so a scorekeeper may correct a lineup to include them.
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // Final matches are protected: no delete, no sub changes, no auto-schedule. Reopen clears it.
  r = await api('DELETE', `/matches/${alphaMatch.id}`);
  assert.equal(r.status, 409);
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[2].id, outPlayerId: players[8].id, inPlayerId: players[14].id } });
  assert.equal(r.status, 409, 'week 2 has a final, so subs are locked');
  r = await api('POST', '/weeks/2/auto-schedule', { body: {} });
  assert.equal(r.status, 409);
  r = await api('POST', `/matches/${alphaMatch.id}/reopen`, { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.matches.find((m) => m.id === alphaMatch.id).status, 'scheduled');
  assert.equal(r.body.state.matches.find((m) => m.id === alphaMatch.id).games.length, 0);
  assert.equal(r.body.state.standings.finalsCount, 2);
  // Remove Zoe's sub, then she can be signed permanently (Alpha currently has 4, max 5).
  r = await api('DELETE', `/weeks/2/subs/${subId}`);
  assert.equal(r.status, 200);
  r = await api('POST', `/teams/${teams[0].id}/roster`, { body: { playerId: players[13].id } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state.teams.find((tm) => tm.id === teams[0].id).roster.length, 5);
  r = await api('POST', `/teams/${teams[0].id}/roster`, { body: { playerId: players[14].id } });
  assert.equal(r.status, 409, 'roster full at max 5');

  // Removing a rostered player clears an existing week sub that replaced them.
  r = await api('POST', '/weeks/3/subs', { body: { teamId: teams[1].id, outPlayerId: players[4].id, inPlayerId: players[14].id } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await api('DELETE', `/teams/${teams[1].id}/roster/${players[4].id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.state.weeks[2].subs.length, 0);
  assert.equal(r.body.state.teams.find((tm) => tm.id === teams[1].id).roster.length, 2);
  // Zane is free again; add him back to Bravo's roster? Bravo 3, max 5, yes.
  r = await api('POST', `/teams/${teams[1].id}/roster`, { body: { playerId: players[14].id } });
  assert.equal(r.status, 200);

  // Manual match creation in week 3: one slot is open, one team has a bye.
  const scheduledW3 = state.matches.find((m) => m.weekNumber === 3);
  const byeTeam = [teams[0], teams[1], teams[3]].find((tm) => tm.id !== scheduledW3.homeTeamId && tm.id !== scheduledW3.awayTeamId);
  const usedSlots = new Set([`${scheduledW3.time}|${scheduledW3.court}`]);
  const openSlot = ['18:00', '19:00'].flatMap((time) => ['Court 1', 'Court 2'].map((court) => ({ time, court }))).find((s) => !usedSlots.has(`${s.time}|${s.court}`));
  r = await api('POST', `/weeks/${scheduledW3.weekNumber}/matches`, { body: { homeTeamId: byeTeam.id, awayTeamId: teams[2].id, court: 'Court 1', time: '18:00' } });
  // That exact slot may be the occupied one; choose openSlot if different.
  if (r.status === 409 && openSlot && !(openSlot.court === 'Court 1' && openSlot.time === '18:00')) {
    r = await api('POST', '/weeks/3/matches', { body: { homeTeamId: byeTeam.id, awayTeamId: teams[2].id, court: openSlot.court, time: openSlot.time } });
  }
  // A manually-created week 3 match may or may not collide depending on week-3 slot assignment; ensure success by picking openSlot directly.
  if (r.status !== 200) {
    r = await api('GET', '/bootstrap');
    const currentW3 = r.body.state.matches.filter((m) => m.weekNumber === 3);
    const occupied = new Set(currentW3.map((m) => `${m.time}|${m.court}`));
    const free = ['18:00', '19:00'].flatMap((time) => ['Court 1', 'Court 2'].map((court) => ({ time, court }))).find((s) => !occupied.has(`${s.time}|${s.court}`));
    r = await api('POST', '/weeks/3/matches', { body: { homeTeamId: byeTeam.id, awayTeamId: teams[2].id, court: free.court, time: free.time } });
  }
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const manualMatch = r.body.state.matches.find((m) => m.weekNumber === 3 && m.id !== scheduledW3.id);
  assert.ok(manualMatch);
  assert.equal(manualMatch.round, manualMatch.time === '18:00' ? 1 : 2, 'manual match gets the round for its start time');
  r = await api('POST', '/weeks/3/matches', { body: { homeTeamId: byeTeam.id, awayTeamId: teams[2].id, court: manualMatch.court, time: manualMatch.time } });
  assert.equal(r.status, 409);
  r = await api('DELETE', `/matches/${manualMatch.id}`);
  assert.equal(r.status, 200);

  // Player management and history protection.
  r = await api('PUT', `/players/${players[14].id}`, { body: { name: 'Zane Freeman' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.players.find((p) => p.id === players[14].id).name, 'Zane Freeman');
  r = await api('PUT', `/players/${players[14].id}`, { body: { active: false } });
  assert.equal(r.status, 200);
  r = await api('POST', '/weeks/2/subs', { body: { teamId: teams[2].id, outPlayerId: players[8].id, inPlayerId: players[14].id } });
  assert.equal(r.status, 409, 'inactive player cannot be used as a sub');
  r = await api('DELETE', `/players/${players[0].id}`);
  assert.equal(r.status, 409, 'player on roster / in history cannot be hard-deleted');
  r = await api('POST', '/players', { body: { name: 'Temp Player' } });
  const temp = r.body.state.players.find((p) => p.name === 'Temp Player');
  r = await api('DELETE', `/players/${temp.id}`);
  assert.equal(r.status, 200);

  // Team deletion is blocked while matches exist.
  r = await api('DELETE', `/teams/${teams[2].id}`);
  assert.equal(r.status, 409);

  // League settings validation against existing data.
  r = await api('PUT', '/league', { body: { ...leagueBody, weeks: 2 } });
  assert.equal(r.status, 409, 'cannot drop week 3 while it has matches');
  assert.match(r.body.message, /Week 3 still has a match/);
  r = await api('PUT', '/league', { body: { ...leagueBody, maxRosterSize: 3 } });
  assert.equal(r.status, 409, 'cannot set max roster below existing roster size');
  r = await api('PUT', '/league', { body: { ...leagueBody, courts: ['Championship Court'] } });
  assert.equal(r.status, 409, 'cannot remove a court in use');
  r = await api('PUT', '/league', { body: { ...leagueBody, name: 'Renamed League', weeks: 4 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state.weeks.length, 4);
  assert.equal(r.body.state.weeks[3].date, '2027-01-28');
  assert.equal(r.body.state.league.name, 'Renamed League');

  // Unknown routes and malformed JSON.
  r = await api('GET', '/nope');
  assert.equal(r.status, 404);
  const raw = await api('POST', '/players', { body: undefined });
  assert.equal(raw.status, 400);
});

test('singles league with draw scoring and under-the-lights lineup rules', async (t) => {
  const { api, cleanup } = await makeClient();
  t.after(cleanup);
  const singles = {
    ...leagueBody, name: 'Singles Ladder', gameType: 'singles', gamesPerMatch: 2,
    minRosterSize: 2, maxRosterSize: 4, minAvailablePerTeam: 1, winPoints: 3, drawPoints: 1, lossPoints: 0,
    weeks: 1,
  };
  let r = await api('PUT', '/league', { body: singles });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ps = [];
  for (const name of ['Solo One', 'Solo Two', 'Solo Three', 'Solo Four']) {
    r = await api('POST', '/players', { body: { name } });
    ps.push(r.body.state.players.find((p) => p.name === name));
  }
  const tA = (await api('POST', '/teams', { body: { name: 'Aces' } })).body.state.teams.find((x) => x.name === 'Aces');
  const tB = (await api('POST', '/teams', { body: { name: 'Deuces' } })).body.state.teams.find((x) => x.name === 'Deuces');
  await api('POST', `/teams/${tA.id}/roster`, { body: { playerId: ps[0].id } });
  await api('POST', `/teams/${tA.id}/roster`, { body: { playerId: ps[1].id } });
  await api('POST', `/teams/${tB.id}/roster`, { body: { playerId: ps[2].id } });
  await api('POST', `/teams/${tB.id}/roster`, { body: { playerId: ps[3].id } });
  r = await api('POST', '/weeks/1/auto-schedule', { body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const match = r.body.state.matches[0];
  const homeIsA = match.homeTeamId === tA.id;
  const homeP = homeIsA ? ps.slice(0, 2) : ps.slice(2, 4);
  const awayP = homeIsA ? ps.slice(2, 4) : ps.slice(0, 2);
  const games = [
    { homePlayers: [homeP[0].id], awayPlayers: [awayP[0].id], homeScore: 11, awayScore: 7 },
    { homePlayers: [homeP[1].id], awayPlayers: [awayP[1].id], homeScore: 9, awayScore: 11 },
  ];
  r = await api('PUT', `/matches/${match.id}`, { body: { status: 'final', games } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const table = r.body.state.standings;
  assert.equal(table.teams.length, 2);
  assert.ok(table.teams.every((x) => x.points === 1 && x.draws === 1 && x.wins === 0 && x.losses === 0));
  const activePlayers = table.players.filter((p) => p.gamesPlayed > 0);
  assert.equal(activePlayers.length, 4);
  assert.ok(activePlayers.every((p) => p.gamesPlayed === 1 && p.wins + p.losses === 1));
  assert.equal(activePlayers.filter((p) => p.wins === 1).length, 2);
  assert.equal(activePlayers.filter((p) => p.losses === 1).length, 2);
  // Singles lineups need exactly one player per side.
  r = await api('PUT', `/matches/${match.id}`, { body: { status: 'final', games: [{ ...games[0], homePlayers: homeP.map((p) => p.id) }, games[1]] } });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /exactly 1 player/);
});
