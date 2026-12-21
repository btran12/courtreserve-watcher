import test from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveRoster, validateFinalMatch, validateLeague, computeStandings, planWeekSchedule,
  buildState, isGameScoreValid, sanitizeGamesInput, playersPerGameFor, addDays, clampInt,
} from '../lambda/domain.mjs';

export function sampleLeague(overrides = {}) {
  return validateLeague({
    name: 'Thursday Night Dinks', season: 'Winter 2027', venue: 'Rec Center',
    startDate: '2027-01-07', weeks: 8,
    gameType: 'doubles', gamesPerMatch: 3, pointsToWin: 11, winBy: 2, scoringType: 'side-out',
    winPoints: 2, drawPoints: 1, lossPoints: 0,
    minRosterSize: 3, maxRosterSize: 6, minAvailablePerTeam: 2, maxSubsPerWeek: 2,
    courts: ['Court 1', 'Court 2'], timeSlots: ['19:00', '18:00'],
    ...overrides,
  });
}

let seq = 0;
export function player(name, extra = {}) {
  seq += 1;
  return { id: `p${seq}`, name, active: true, dupr: 3.5, gender: 'X', email: `${seq}@example.com`, phone: '', notes: '', ...extra };
}
export function team(name, roster, extra = {}) {
  seq += 1;
  return { id: `t${seq}`, name, color: '#0E7A6B', active: true, roster, captainId: roster[0] || null, ...extra };
}
export function week(n, extra = {}) {
  return { weekNumber: n, date: addDays('2027-01-07', (n - 1) * 7), availability: {}, subs: [], ...extra };
}
export function game(homePlayers, awayPlayers, homeScore, awayScore) {
  return { homePlayers, awayPlayers, homeScore, awayScore };
}

const T = (id) => id;

test('league validation normalizes times, courts and defaults', () => {
  const l = sampleLeague();
  assert.deepEqual(l.timeSlots, ['18:00', '19:00']);
  assert.equal(l.minRosterSize, 3);
  assert.equal(playersPerGameFor('doubles'), 2);
  assert.equal(playersPerGameFor('singles'), 1);
  assert.throws(() => sampleLeague({ gamesPerMatch: 0 }), /between 1 and 15/);
  assert.throws(() => sampleLeague({ courts: ['Court 1', 'court 1'] }), /listed twice/);
  assert.throws(() => sampleLeague({ timeSlots: ['7pm'] }), /HH:MM/);
  assert.throws(() => sampleLeague({ minAvailablePerTeam: 4, minRosterSize: 3 }), /cannot exceed the minimum roster size/);
  assert.throws(() => sampleLeague({ maxRosterSize: 2, minRosterSize: 3 }), /at least the minimum roster size/);
  assert.throws(() => sampleLeague({ startDate: '2027-02-30' }), /valid date/);
  const singles = sampleLeague({ gameType: 'singles', minRosterSize: 2, minAvailablePerTeam: 1 });
  assert.equal(singles.minAvailablePerTeam, 1);
  assert.throws(() => sampleLeague({ gameType: 'singles', minAvailablePerTeam: 0, minRosterSize: 2 }), /between 1 and 30/);
});

test('date helper crosses month and year boundaries in UTC', () => {
  assert.equal(addDays('2026-12-28', 7), '2027-01-04');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(clampInt(12, 0, 10), 10);
});

test('effective roster swaps out a player for the week only and subs are scoped to the week', () => {
  const roster = ['a', 'b', 'c'];
  const teamA = team('A', roster);
  const w1 = week(1, { subs: [{ id: 's1', teamId: teamA.id, outPlayerId: 'b', inPlayerId: 'sub1' }] });
  const w2 = week(2);
  assert.deepEqual(effectiveRoster(teamA, w1), ['a', 'c', 'sub1']);
  assert.deepEqual(effectiveRoster(teamA, w2), roster);
  assert.deepEqual(teamA.roster, roster);
});

test('score validation enforces target, win-by and no ties', () => {
  const l = sampleLeague();
  assert.equal(isGameScoreValid(l, game([], [], 11, 9)), true);
  assert.equal(isGameScoreValid(l, game([], [], 12, 10)), true);
  assert.equal(isGameScoreValid(l, game([], [], 11, 10)), false);
  assert.equal(isGameScoreValid(l, game([], [], 10, 8)), false);
  assert.equal(isGameScoreValid(l, game([], [], 11, 11)), false);
  assert.equal(isGameScoreValid(sampleLeague({ winBy: 1 }), game([], [], 11, 10)), true);
});

test('final match validation checks game count, lineups and scores', () => {
  const l = sampleLeague();
  const p = Array.from({ length: 6 }, (_, i) => player(`P${i}`));
  const A = team('A', [p[0].id, p[1].id, p[2].id]);
  const B = team('B', [p[3].id, p[4].id, p[5].id]);
  const w = week(1);
  const playerMap = new Map(p.map((x) => [x.id, x]));
  const match = {
    homeTeamId: A.id, awayTeamId: B.id,
    games: [
      game([p[0].id, p[1].id], [p[3].id, p[4].id], 11, 7),
      game([p[1].id, p[2].id], [p[4].id, p[5].id], 9, 11),
      game([p[0].id, p[2].id], [p[3].id, p[5].id], 11, 8),
    ],
  };
  assert.equal(validateFinalMatch(l, match, w, [A, B], playerMap), null);
  assert.match(validateFinalMatch(l, { ...match, games: match.games.slice(0, 2) }, w, [A, B], playerMap), /Record all 3 games/);
  const badLineup = JSON.parse(JSON.stringify(match));
  badLineup.games[0].homePlayers = [p[0].id, p[3].id];
  assert.match(validateFinalMatch(l, badLineup, w, [A, B], playerMap), /not on A's roster/);
  const shortLineup = JSON.parse(JSON.stringify(match));
  shortLineup.games[1].awayPlayers = [p[4].id];
  assert.match(validateFinalMatch(l, shortLineup, w, [A, B], playerMap), /exactly 2 players/);
  const tie = JSON.parse(JSON.stringify(match));
  tie.games[2].homeScore = 11; tie.games[2].awayScore = 11;
  assert.match(validateFinalMatch(l, tie, w, [A, B], playerMap), /cannot end in a tie/);
  // A substitute is eligible for that team that week, even though not on the permanent roster.
  const subPlayer = player('Sub');
  playerMap.set(subPlayer.id, subPlayer);
  const wSub = week(1, { subs: [{ id: 's', teamId: A.id, outPlayerId: p[2].id, inPlayerId: subPlayer.id }] });
  const subLineup = JSON.parse(JSON.stringify(match));
  // Game 1 had p0 + p1, game 2 p1 + p2, game 3 p0 + p2. After swapping p2 for the sub:
  subLineup.games[0].homePlayers = [p[0].id, p[1].id];
  subLineup.games[1].homePlayers = [p[1].id, subPlayer.id];
  subLineup.games[2].homePlayers = [p[0].id, subPlayer.id];
  assert.equal(validateFinalMatch(l, subLineup, wSub, [A, B], playerMap), null);
  assert.match(validateFinalMatch(l, subLineup, w, [A, B], playerMap), /not on A's roster/);
});

test('sanitizeGamesInput normalizes scores and rejects malformed input', () => {
  const games = sanitizeGamesInput([{ homePlayers: ['a', 'b'], awayPlayers: ['c', 'd'], homeScore: '11', awayScore: 7 }]);
  assert.deepEqual(games[0], { homePlayers: ['a', 'b'], awayPlayers: ['c', 'd'], homeScore: 11, awayScore: 7 });
  assert.throws(() => sanitizeGamesInput('nope'), /list/);
});

test('six-team round robin: scheduler meets every pair once, fills slots and balances home/away', () => {
  const l = sampleLeague({ courts: ['Court 1', 'Court 2'], timeSlots: ['18:00', '19:00'] });
  const players = Array.from({ length: 24 }, (_, i) => player(`P${i}`));
  const teams = Array.from({ length: 6 }, (_, i) => team(`Team ${String.fromCharCode(65 + i)}`, players.slice(i * 4, i * 4 + 4).map((p) => p.id)));
  const history = [];
  const pairCounts = new Map();
  const homeCounts = new Map(teams.map((t) => [t.id, 0]));
  const awayCounts = new Map(teams.map((t) => [t.id, 0]));

  for (let wk = 1; wk <= 5; wk += 1) {
    const { planned, summary } = planWeekSchedule({ league: l, teams, players, week: week(wk), historyMatches: history });
    assert.equal(planned.length, 3, 'all six teams play every week');
    assert.equal(summary.ineligible.length, 0);
    assert.equal(summary.sitOuts.length, 0);
    const seen = new Set();
    const slots = new Set();
    for (const m of planned) {
      assert.ok(!seen.has(m.homeTeamId) && !seen.has(m.awayTeamId), 'each team plays once per week');
      seen.add(m.homeTeamId); seen.add(m.awayTeamId);
      assert.ok(l.courts.includes(m.court) && l.timeSlots.includes(m.time));
      const slotKey = `${m.court}|${m.time}`;
      assert.ok(!slots.has(slotKey), 'no two matches share a court and time');
      slots.add(slotKey);
      const key = [m.homeTeamId, m.awayTeamId].sort().join('|');
      pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      homeCounts.set(m.homeTeamId, homeCounts.get(m.homeTeamId) + 1);
      awayCounts.set(m.awayTeamId, awayCounts.get(m.awayTeamId) + 1);
      history.push({ weekNumber: wk, homeTeamId: m.homeTeamId, awayTeamId: m.awayTeamId });
    }
  }
  assert.equal(pairCounts.size, 15, 'all 15 unique pairings across 5 weeks');
  assert.ok([...pairCounts.values()].every((v) => v === 1), 'no rematches');
  for (const t of teams) {
    assert.ok(Math.abs(homeCounts.get(t.id) - awayCounts.get(t.id)) <= 1, 'home/away balanced within one');
  }
});

test('scheduler fills rounds across available courts before moving to the next start time', () => {
  const l = sampleLeague({ courts: ['Court A', 'Court B', 'Court C'], timeSlots: ['19:00', '17:30'] });
  const players = Array.from({ length: 32 }, (_, i) => player(`P${i}`));
  const teams = Array.from({ length: 8 }, (_, i) => team(`Team ${String.fromCharCode(65 + i)}`, players.slice(i * 4, i * 4 + 4).map((p) => p.id)));
  const { planned, summary } = planWeekSchedule({ league: l, teams, players, week: week(1), historyMatches: [] });
  assert.equal(planned.length, 4, 'eight teams make four matches');
  assert.equal(summary.roundsUsed, 2);
  assert.ok(planned.every((m) => Number.isInteger(m.round)), 'each match has a round number');
  assert.deepEqual(planned.filter((m) => m.round === 1).map((m) => m.time), ['17:30', '17:30', '17:30']);
  assert.deepEqual(planned.filter((m) => m.round === 1).map((m) => m.court).sort(), ['Court A', 'Court B', 'Court C']);
  assert.equal(planned.filter((m) => m.round === 2).length, 1);
  assert.equal(planned.filter((m) => m.round === 2)[0].time, '19:00');
  assert.equal(planned.filter((m) => m.round === 2)[0].court, 'Court A');
  assert.equal(new Set(planned.flatMap((m) => [m.homeTeamId, m.awayTeamId])).size, 8, 'every team plays once');

  // Fewer matches than courts stay in Round 1; empty later rounds are not created.
  const lOneRound = sampleLeague({ courts: ['Court 1', 'Court 2'], timeSlots: ['18:00', '19:00'] });
  const fourTeams = teams.slice(0, 4);
  const firstFourPlayers = players.slice(0, 16);
  const one = planWeekSchedule({ league: lOneRound, teams: fourTeams, players: firstFourPlayers, week: week(1), historyMatches: [] });
  assert.equal(one.planned.length, 2);
  assert.ok(one.planned.every((m) => m.round === 1 && m.time === '18:00'));
  assert.deepEqual(one.planned.map((m) => m.court).sort(), ['Court 1', 'Court 2']);
  assert.equal(one.summary.roundsUsed, 1);
});

test('odd team count rotates byes fairly', () => {
  const l = sampleLeague({ courts: ['Court 1'], timeSlots: ['18:00'] });
  const players = Array.from({ length: 12 }, (_, i) => player(`P${i}`));
  const teams = Array.from({ length: 3 }, (_, i) => team(`T${i}`, players.slice(i * 4, i * 4 + 4).map((p) => p.id)));
  const history = [];
  const byes = new Map(teams.map((t) => [t.id, 0]));
  const plays = new Map(teams.map((t) => [t.id, 0]));
  for (let wk = 1; wk <= 6; wk += 1) {
    const { planned, summary } = planWeekSchedule({ league: l, teams, players, week: week(wk), historyMatches: history });
    assert.equal(planned.length, 1);
    assert.equal(summary.sitOuts.length, 1);
    byes.set(summary.sitOuts[0].teamId, byes.get(summary.sitOuts[0].teamId) + 1);
    for (const id of [planned[0].homeTeamId, planned[0].awayTeamId]) plays.set(id, plays.get(id) + 1);
    history.push({ weekNumber: wk, homeTeamId: planned[0].homeTeamId, awayTeamId: planned[0].awayTeamId });
  }
  assert.deepEqual([...byes.values()].sort(), [2, 2, 2], 'every team gets two byes in six weeks');
  assert.deepEqual([...plays.values()], [4, 4, 4]);
});

test('availability, minimum roster and substitutes decide who can be scheduled', () => {
  const l = sampleLeague({ courts: ['Court 1'], timeSlots: ['18:00'] });
  const players = Array.from({ length: 16 }, (_, i) => player(`P${i}`));
  const ids = (start) => players.slice(start, start + 3).map((p) => p.id);
  const A = team('A', ids(0));
  const B = team('B', ids(3));
  const C = team('C', ids(6));
  const D = team('D', ids(9));
  const short = team('E', players.slice(12, 14).map((p) => p.id)); // below minimum roster of 3
  const sub = players[14];
  const w = week(1, {
    availability: { [players[3].id]: false, [players[4].id]: false }, // B has one available regular
    subs: [{ id: 's1', teamId: B.id, outPlayerId: players[3].id, inPlayerId: sub.id }],
  });
  const { planned, summary } = planWeekSchedule({ league: l, teams: [A, B, C, D, short], players, week: w, historyMatches: [] });
  assert.equal(planned.length, 1, 'one court and time slot allows one match');
  const ineligible = summary.ineligible.map((x) => x.teamId);
  assert.deepEqual(ineligible, [short.id], 'only the short roster is ineligible');
  assert.match(summary.ineligible[0].reason, /below league minimum/);
  assert.equal(summary.sitOuts.length, 2, 'two eligible teams sit out because the slot is taken');
  assert.ok(summary.sitOuts.every((x) => /No open court/.test(x.reason)));

  // Without the sub, B only has one available player and cannot be scheduled.
  const wNoSub = week(1, { availability: { [players[3].id]: false, [players[4].id]: false } });
  const out2 = planWeekSchedule({ league: l, teams: [A, B, C, D], players, week: wNoSub, historyMatches: [] });
  assert.equal(out2.planned.length, 1);
  assert.ok(out2.summary.ineligible.some((x) => x.teamId === B.id && /Only 1 available/.test(x.reason)));
  assert.equal(out2.summary.sitOuts.length, 1, 'three eligible teams leave one on a bye');
  assert.match(out2.summary.sitOuts[0].reason, /Bye week/);
  assert.ok([A.id, C.id, D.id].includes(out2.summary.sitOuts[0].teamId));
});

test('slot limit caps matches and shares them around', () => {
  const l = sampleLeague({ courts: ['Court 1'], timeSlots: ['18:00'] });
  const players = Array.from({ length: 24 }, (_, i) => player(`P${i}`));
  const teams = Array.from({ length: 6 }, (_, i) => team(`T${i}`, players.slice(i * 4, i * 4 + 4).map((p) => p.id)));
  const history = [];
  const counts = new Map(teams.map((t) => [t.id, 0]));
  for (let wk = 1; wk <= 6; wk += 1) {
    const { planned, summary } = planWeekSchedule({ league: l, teams, players, week: week(wk), historyMatches: history });
    assert.equal(planned.length, 1);
    assert.equal(summary.sitOuts.length, 4);
    for (const id of [planned[0].homeTeamId, planned[0].awayTeamId]) counts.set(id, counts.get(id) + 1);
    history.push({ weekNumber: wk, homeTeamId: planned[0].homeTeamId, awayTeamId: planned[0].awayTeamId });
  }
  assert.ok([...counts.values()].every((c) => c === 2), 'six weeks of one match each gives every team two games');
});

test('standings compute team points, games, point differential and player records', () => {
  const l = sampleLeague();
  const players = Array.from({ length: 9 }, (_, i) => player(`P${i}`));
  const A = team('Alpha', [players[0].id, players[1].id, players[2].id]);
  const B = team('Bravo', [players[3].id, players[4].id, players[5].id]);
  const C = team('Charlie', [players[6].id, players[7].id, players[8].id]);
  const matches = [
    {
      id: 'm1', weekNumber: 1, homeTeamId: A.id, awayTeamId: B.id, status: 'final', finalizedAt: 1,
      games: [
        game([players[0].id, players[1].id], [players[3].id, players[4].id], 11, 7),
        game([players[1].id, players[2].id], [players[4].id, players[5].id], 9, 11),
        game([players[0].id, players[2].id], [players[3].id, players[5].id], 11, 8),
      ],
    },
    {
      id: 'm2', weekNumber: 2, homeTeamId: C.id, awayTeamId: A.id, status: 'final', finalizedAt: 2,
      games: [
        game([players[6].id, players[7].id], [players[0].id, players[1].id], 11, 5),
        game([players[7].id, players[8].id], [players[1].id, players[2].id], 11, 13),
        game([players[6].id, players[8].id], [players[0].id, 'sub-x'], 11, 9),
      ],
    },
    { id: 'm3', weekNumber: 3, homeTeamId: A.id, awayTeamId: C.id, status: 'scheduled', games: [] },
  ];
  const subPlayer = player('Sub X');
  const allPlayers = [...players, subPlayer];
  const finals = matches.map((m) => m.id === 'm2' ? {
    ...m, games: m.games.map((g, i) => i === 2 ? { ...g, awayPlayers: [players[0].id, subPlayer.id] } : g),
  } : m);
  const s = computeStandings(l, [A, B, C], allPlayers, finals);
  const rowA = s.teams.find((t) => t.teamId === A.id);
  const rowB = s.teams.find((t) => t.teamId === B.id);
  const rowC = s.teams.find((t) => t.teamId === C.id);
  assert.equal(s.finalsCount, 2);
  assert.equal(rowA.played, 2); assert.equal(rowA.wins, 1); assert.equal(rowA.losses, 1); assert.equal(rowA.points, 2);
  assert.equal(rowA.gameWins, 3); assert.equal(rowA.gameLosses, 3); assert.equal(rowA.gameDiff, 0);
  assert.equal(rowA.pointsFor, 11 + 9 + 11 + 5 + 13 + 9); assert.equal(rowA.pointsAgainst, 7 + 11 + 8 + 11 + 11 + 11);
  assert.equal(rowC.points, 2); assert.equal(rowC.wins, 1); assert.equal(rowC.rank, 1);
  assert.equal(rowA.rank, 2); assert.equal(rowB.points, 0); assert.equal(rowB.rank, 3);
  const p0 = s.players.find((p) => p.playerId === players[0].id);
  assert.equal(p0.gamesPlayed, 4); assert.equal(p0.wins, 2); assert.equal(p0.losses, 2);
  assert.equal(p0.teamId, A.id);
  const subRow = s.players.find((p) => p.playerId === subPlayer.id);
  assert.equal(subRow.gamesPlayed, 1); assert.equal(subRow.losses, 1); assert.equal(subRow.teamId, null); assert.equal(subRow.subGames, 1);
  // Rostered players with no games yet are still listed at the bottom.
  assert.ok(s.players.some((p) => p.playerId === players[3].id && p.gamesPlayed === 2 && p.wins === 0 && p.losses === 2));
});

test('buildState strips contact info for public viewers and includes it for admins', () => {
  const l = sampleLeague({ weeks: 2 });
  const items = [
    { type: 'league', sk: 'LEAGUE', ...l, courts: l.courts, timeSlots: l.timeSlots, activity: [{ id: 'a', ts: 1, type: 'league', text: 'Created' }] },
    { type: 'player', sk: 'PLAYER#p1', id: 'p1', name: 'Ada', dupr: 4.1, gender: 'F', email: 'ada@example.com', phone: '555', notes: 'lefty', active: true },
    { type: 'team', sk: 'TEAM#t1', id: 't1', name: 'Alpha', color: '#0E7A6B', active: true, roster: ['p1'], captainId: 'p1' },
    { type: 'week', sk: 'WEEK#01', weekNumber: 1, date: '2027-01-07', availability: {}, subs: [], scheduleSummary: null },
    { type: 'week', sk: 'WEEK#02', weekNumber: 2, date: '2027-01-14', availability: {}, subs: [], scheduleSummary: null },
  ];
  const pub = buildState(items, { isAdmin: false, storage: 'dynamodb', now: 5 });
  assert.equal(pub.players[0].email, undefined);
  assert.equal(pub.players[0].teamId, 't1');
  assert.equal(pub.meta.storage, 'dynamodb');
  assert.equal(pub.weeks.length, 2);
  const adm = buildState(items, { isAdmin: true, storage: 'dynamodb', now: 5 });
  assert.equal(adm.players[0].email, 'ada@example.com');
  assert.equal(adm.players[0].notes, 'lefty');
  assert.equal(adm.activity[0].text, 'Created');
  const empty = buildState([], { storage: 'file' });
  assert.equal(empty.league, null);
  assert.deepEqual(empty.weeks, []);
});
