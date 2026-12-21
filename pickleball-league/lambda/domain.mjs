// Pure domain logic for DinkLeague: validation, weekly scheduling, standings.
// No AWS or HTTP dependencies here so it can be unit-tested and reused by the local server.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export const TEAM_COLORS = [
  '#0E7A6B', '#2563EB', '#E4572E', '#8B5CF6', '#D97706',
  '#DB2777', '#0891B2', '#4D7C0F', '#475569', '#B91C1C',
];

export const GENDERS = ['', 'M', 'F', 'X'];
export const SCORING_TYPES = ['side-out', 'rally'];
export const GAME_TYPES = ['doubles', 'singles'];
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MAX_TEXT = { leagueName: 80, season: 60, venue: 100, team: 40, player: 50, court: 40 };

export const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const pad2 = (n) => String(n).padStart(2, '0');

export function playersPerGameFor(gameType) {
  return gameType === 'singles' ? 1 : 2;
}

export function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function isValidDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function reqString(value, label, min, max) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new ApiError(400, `${label} must be text.`);
  const s = value.replace(/\s+/g, ' ').trim();
  if (s.length < min) throw new ApiError(400, min <= 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`);
  if (s.length > max) throw new ApiError(400, `${label} must be ${max} characters or fewer.`);
  return s;
}

function optString(value, label, max) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new ApiError(400, `${label} must be text.`);
  const s = value.replace(/\s+/g, ' ').trim();
  if (s.length > max) throw new ApiError(400, `${label} must be ${max} characters or fewer.`);
  return s;
}

function optMultiline(value, label, max) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new ApiError(400, `${label} must be text.`);
  const s = value.trim();
  if (s.length > max) throw new ApiError(400, `${label} must be ${max} characters or fewer.`);
  return s;
}

function intIn(value, label, min, max) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw new ApiError(400, `${label} must be a whole number.`);
  }
  if (n < min || n > max) throw new ApiError(400, `${label} must be between ${min} and ${max}.`);
  return n;
}

export function validateLeague(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'League details are required.');
  const name = reqString(input.name, 'League name', 1, MAX_TEXT.leagueName);
  const season = optString(input.season, 'Season', MAX_TEXT.season);
  const venue = optString(input.venue, 'Venue', MAX_TEXT.venue);
  if (!isValidDate(input.startDate)) throw new ApiError(400, 'First league night must be a valid date (YYYY-MM-DD).');
  const startDate = input.startDate;
  const weeks = intIn(input.weeks, 'Number of weeks', 1, 30);

  const gameType = String(input.gameType || 'doubles');
  if (!GAME_TYPES.includes(gameType)) throw new ApiError(400, 'Game type must be doubles or singles.');
  const ppg = playersPerGameFor(gameType);
  const gamesPerMatch = intIn(input.gamesPerMatch, 'Games per team each week', 1, 15);
  const pointsToWin = intIn(input.pointsToWin, 'Points to win', 5, 99);
  const winBy = intIn(input.winBy, 'Win by', 1, 5);
  const scoringType = String(input.scoringType || 'side-out');
  if (!SCORING_TYPES.includes(scoringType)) throw new ApiError(400, 'Scoring type must be side-out or rally.');
  const winPoints = intIn(input.winPoints, 'Points for a win', 0, 100);
  const drawPoints = intIn(input.drawPoints, 'Points for a draw', 0, 100);
  const lossPoints = intIn(input.lossPoints, 'Points for a loss', 0, 100);

  const minRosterSize = intIn(input.minRosterSize, 'Minimum roster size', ppg, 30);
  const maxRosterSize = intIn(input.maxRosterSize, 'Maximum roster size', ppg, 30);
  if (maxRosterSize < minRosterSize) throw new ApiError(400, 'Maximum roster size must be at least the minimum roster size.');
  const minAvailablePerTeam = intIn(input.minAvailablePerTeam, 'Minimum available per match', ppg, 30);
  if (minAvailablePerTeam < ppg) {
    throw new ApiError(400, `A ${gameType} match needs at least ${ppg} available player${ppg > 1 ? 's' : ''} per team.`);
  }
  if (minAvailablePerTeam > maxRosterSize) throw new ApiError(400, 'Minimum available per match cannot exceed the maximum roster size.');
  if (minAvailablePerTeam > minRosterSize) throw new ApiError(400, 'Minimum available per match cannot exceed the minimum roster size.');
  const maxSubsPerWeek = intIn(input.maxSubsPerWeek, 'Maximum subs per team per week', 0, 10);

  if (!Array.isArray(input.courts) || input.courts.length < 1) throw new ApiError(400, 'Add at least one court.');
  if (input.courts.length > 12) throw new ApiError(400, 'A league can use up to 12 courts.');
  const courts = [];
  const seenCourts = new Set();
  for (const raw of input.courts) {
    const c = reqString(raw, 'Court name', 1, MAX_TEXT.court);
    const key = c.toLowerCase();
    if (seenCourts.has(key)) throw new ApiError(400, `Court "${c}" is listed twice.`);
    seenCourts.add(key);
    courts.push(c);
  }

  if (!Array.isArray(input.timeSlots) || input.timeSlots.length < 1) throw new ApiError(400, 'Add at least one start time.');
  if (input.timeSlots.length > 12) throw new ApiError(400, 'A league can use up to 12 start times.');
  const timeSet = new Set();
  for (const raw of input.timeSlots) {
    const t = String(raw || '').trim();
    if (!TIME_RE.test(t)) throw new ApiError(400, `Start time "${raw}" must use HH:MM (24-hour).`);
    timeSet.add(t);
  }
  const timeSlots = [...timeSet].sort();

  const normalized = {
    name, season, venue, startDate, weeks,
    gameType, gamesPerMatch, pointsToWin, winBy, scoringType,
    winPoints, drawPoints, lossPoints,
    minRosterSize, maxRosterSize, minAvailablePerTeam, maxSubsPerWeek,
    courts, timeSlots,
  };

  if (existing) {
    // Guard changes that would orphan or break existing records.
    const removedWeeks = (existing._weeks || []).filter((w) => w.weekNumber > weeks);
    const removedSet = new Set(removedWeeks.map((w) => w.weekNumber));
    const orphan = (existing._matches || []).find((m) => removedSet.has(m.weekNumber));
    if (orphan) {
      throw new ApiError(409, `Week ${orphan.weekNumber} still has a match. Remove its matches before shortening the season.`);
    }
    const badSlot = (existing._matches || []).find((m) => !courts.includes(m.court) || !timeSlots.includes(m.time));
    if (badSlot) {
      throw new ApiError(409, `A match in week ${badSlot.weekNumber} uses ${badSlot.court} at ${badSlot.time}. Keep that court and start time, or remove the match first.`);
    }
    const biggestRoster = Math.max(0, ...(existing._teams || []).map((t) => (t.roster || []).length));
    if (maxRosterSize < biggestRoster) {
      throw new ApiError(409, `A team already carries ${biggestRoster} players. Maximum roster size cannot be lower than that.`);
    }
  }

  return normalized;
}

export function validatePlayer(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'Player details are required.');
  const name = reqString(input.name, 'Player name', 1, MAX_TEXT.player);
  let dupr = input.dupr;
  if (dupr === '' || dupr == null) dupr = null;
  else {
    dupr = typeof dupr === 'string' ? Number(dupr) : dupr;
    if (typeof dupr !== 'number' || !Number.isFinite(dupr) || dupr < 0 || dupr > 9) {
      throw new ApiError(400, 'DUPR rating must be a number between 0 and 9 (or left blank).');
    }
    dupr = Math.round(dupr * 1000) / 1000;
  }
  const gender = String(input.gender ?? '');
  if (!GENDERS.includes(gender)) throw new ApiError(400, 'Choose a valid gender option.');
  const email = optString(input.email, 'Email', 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'Email address does not look valid.');
  const phone = optString(input.phone, 'Phone', 40);
  const notes = optMultiline(input.notes, 'Notes', 300);
  let active = true;
  if (existing) active = input.active == null ? existing.active !== false : Boolean(input.active);
  else if (input.active != null) active = Boolean(input.active);
  return { name, dupr, gender, email, phone, notes, active };
}

export function normalizeColor(raw, fallbackIndex = 0) {
  const s = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  return TEAM_COLORS[fallbackIndex % TEAM_COLORS.length];
}

export function validateTeam(input, existing = null, fallbackIndex = 0) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'Team details are required.');
  const name = reqString(input.name, 'Team name', 1, MAX_TEXT.team);
  const color = normalizeColor(input.color, fallbackIndex);
  let active = true;
  if (existing) active = input.active == null ? existing.active !== false : Boolean(input.active);
  else if (input.active != null) active = Boolean(input.active);
  const captainId = input.captainId == null || input.captainId === '' ? null : String(input.captainId);
  return { name, color, active, captainId };
}

// ── Weekly roster helpers ────────────────────────────────────────────────────

export function subForOutPlayer(week, teamId, playerId) {
  return (week.subs || []).find((s) => s.teamId === teamId && s.outPlayerId === playerId) || null;
}

export function weekSubsForTeam(week, teamId) {
  return (week.subs || []).filter((s) => s.teamId === teamId);
}

// The players a team may field in a given week: permanent roster minus anyone
// subbed out, plus anyone subbed in for that week only.
export function effectiveRoster(team, week) {
  const subs = weekSubsForTeam(week, team.id);
  const outIds = new Set(subs.map((s) => s.outPlayerId));
  const seen = new Set();
  const ids = [];
  for (const id of team.roster || []) {
    if (outIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  for (const s of subs) {
    if (!seen.has(s.inPlayerId)) {
      seen.add(s.inPlayerId);
      ids.push(s.inPlayerId);
    }
  }
  return ids;
}

export function availablePlayersForTeam(team, week, playerMap) {
  const availability = week.availability || {};
  return effectiveRoster(team, week).filter((id) => {
    const p = playerMap.get(id);
    return p && p.active !== false && availability[id] !== false;
  });
}

export function rosterProblemsForWeek(league, team, week, playerMap) {
  const problems = [];
  const roster = team.roster || [];
  if (roster.length < league.minRosterSize) {
    problems.push(`Roster below league minimum (${roster.length}/${league.minRosterSize})`);
  }
  const available = availablePlayersForTeam(team, week, playerMap);
  if (available.length < league.minAvailablePerTeam) {
    problems.push(`Only ${available.length} available; league minimum is ${league.minAvailablePerTeam}`);
  }
  return { problems, available };
}

// ── Score / lineups validation ───────────────────────────────────────────────

export function gameWinner(game) {
  if (!game) return null;
  const h = game.homeScore;
  const a = game.awayScore;
  if (h === a) return null;
  return h > a ? 'home' : 'away';
}

export function isGameScoreValid(league, game) {
  if (!game) return false;
  const h = game.homeScore;
  const a = game.awayScore;
  if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || a < 0 || h === a) return false;
  const winner = Math.max(h, a);
  const loser = Math.min(h, a);
  return winner >= league.pointsToWin && winner - loser >= league.winBy;
}

export function gameProblem(league, game, playersPerGame) {
  if (!game) return 'Game is missing.';
  const hp = Array.isArray(game.homePlayers) ? game.homePlayers : [];
  const ap = Array.isArray(game.awayPlayers) ? game.awayPlayers : [];
  const unique = (arr) => new Set(arr).size === arr.length;
  if (hp.length !== playersPerGame) return `Home lineup needs exactly ${playersPerGame} player${playersPerGame > 1 ? 's' : ''}.`;
  if (ap.length !== playersPerGame) return `Away lineup needs exactly ${playersPerGame} player${playersPerGame > 1 ? 's' : ''}.`;
  if (!unique(hp)) return 'A home player is listed twice in the same game.';
  if (!unique(ap)) return 'An away player is listed twice in the same game.';
  const h = game.homeScore;
  const a = game.awayScore;
  if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || a < 0) return 'Scores must be whole numbers of 0 or more.';
  if (h === a) return 'A game cannot end in a tie.';
  const winner = Math.max(h, a);
  const margin = Math.abs(h - a);
  if (winner < league.pointsToWin) return `Winner needs at least ${league.pointsToWin} points.`;
  if (margin < league.winBy) return `Winner must win by at least ${league.winBy}.`;
  return null;
}

// Returns null when the match can be finalized, otherwise a human-readable reason.
export function validateFinalMatch(league, match, week, teams, playerMap) {
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const home = teamById.get(match.homeTeamId);
  const away = teamById.get(match.awayTeamId);
  if (!home || !away) return 'One of the teams no longer exists.';
  const games = Array.isArray(match.games) ? match.games : [];
  if (games.length !== league.gamesPerMatch) {
    return `Record all ${league.gamesPerMatch} game${league.gamesPerMatch > 1 ? 's' : ''} (${games.length} recorded).`;
  }
  const ppg = playersPerGameFor(league.gameType);
  const homePool = new Set(effectiveRoster(home, week));
  const awayPool = new Set(effectiveRoster(away, week));
  for (let i = 0; i < games.length; i += 1) {
    const g = games[i];
    const problem = gameProblem(league, g, ppg);
    if (problem) return `Game ${i + 1}: ${problem}`;
    for (const id of g.homePlayers) {
      if (!homePool.has(id)) return `Game ${i + 1}: a home player is not on ${home.name}'s roster for this week.`;
    }
    for (const id of g.awayPlayers) {
      if (!awayPool.has(id)) return `Game ${i + 1}: an away player is not on ${away.name}'s roster for this week.`;
    }
  }
  return null;
}

export function matchSummaryFromGames(games) {
  let homeGames = 0;
  let awayGames = 0;
  for (const g of games || []) {
    const w = gameWinner(g);
    if (w === 'home') homeGames += 1;
    else if (w === 'away') awayGames += 1;
  }
  return { homeGames, awayGames, winner: homeGames > awayGames ? 'home' : awayGames > homeGames ? 'away' : 'draw' };
}

// ── Standings ────────────────────────────────────────────────────────────────

export function computeStandings(league, teams, players, matches) {
  const teamRows = new Map();
  for (const t of teams) {
    teamRows.set(t.id, {
      teamId: t.id, name: t.name, color: t.color, active: t.active !== false,
      played: 0, wins: 0, losses: 0, draws: 0, points: 0,
      gameWins: 0, gameLosses: 0, gameDiff: 0, pointsFor: 0, pointsAgainst: 0, pointDiff: 0,
      winPct: 0, rank: 0,
    });
  }
  const playerRows = new Map();
  const teamOfPlayer = new Map();
  for (const t of teams) for (const id of t.roster || []) teamOfPlayer.set(id, t);
  for (const p of players) {
    playerRows.set(p.id, {
      playerId: p.id, name: p.name, active: p.active !== false,
      teamId: teamOfPlayer.get(p.id)?.id || null,
      teamName: teamOfPlayer.get(p.id)?.name || null,
      teamColor: teamOfPlayer.get(p.id)?.color || null,
      gamesPlayed: 0, wins: 0, losses: 0, winPct: 0,
      pointsFor: 0, pointsAgainst: 0, pointDiff: 0, rank: 0,
      subGames: 0,
    });
  }

  const finals = (matches || []).filter((m) => m.status === 'final' && Array.isArray(m.games) && m.games.length > 0)
    .slice().sort((a, b) => (a.finalizedAt || a.updatedAt || 0) - (b.finalizedAt || b.updatedAt || 0));

  for (const m of finals) {
    const home = teamRows.get(m.homeTeamId);
    const away = teamRows.get(m.awayTeamId);
    const summary = matchSummaryFromGames(m.games);
    if (home && away) {
      home.played += 1;
      away.played += 1;
      if (summary.winner === 'home') {
        home.wins += 1; away.losses += 1;
        home.points += league.winPoints; away.points += league.lossPoints;
      } else if (summary.winner === 'away') {
        away.wins += 1; home.losses += 1;
        away.points += league.winPoints; home.points += league.lossPoints;
      } else {
        home.draws += 1; away.draws += 1;
        home.points += league.drawPoints; away.points += league.drawPoints;
      }
      home.gameWins += summary.homeGames;
      home.gameLosses += summary.awayGames;
      away.gameWins += summary.awayGames;
      away.gameLosses += summary.homeGames;
      for (const g of m.games) {
        const hw = g.homeScore > g.awayScore;
        home.pointsFor += g.homeScore; home.pointsAgainst += g.awayScore;
        away.pointsFor += g.awayScore; away.pointsAgainst += g.homeScore;
        const credit = (ids, won, pf, pa, side) => {
          for (const id of ids || []) {
            const row = playerRows.get(id);
            if (!row) continue;
            row.gamesPlayed += 1;
            if (won) row.wins += 1; else row.losses += 1;
            row.pointsFor += pf; row.pointsAgainst += pa;
            if (teamOfPlayer.get(id)?.id !== m[`${side}TeamId`]) row.subGames += 1;
          }
        };
        credit(g.homePlayers, hw, g.homeScore, g.awayScore, 'home');
        credit(g.awayPlayers, !hw, g.awayScore, g.homeScore, 'away');
      }
    }
  }

  const teamsOut = [...teamRows.values()].filter((r) => r.active || r.played > 0);
  for (const r of teamsOut) {
    r.gameDiff = r.gameWins - r.gameLosses;
    r.pointDiff = r.pointsFor - r.pointsAgainst;
    r.winPct = r.played ? r.wins / r.played : 0;
  }
  teamsOut.sort((a, b) =>
    b.points - a.points || b.wins - a.wins || b.gameDiff - a.gameDiff || b.pointDiff - a.pointDiff ||
    b.pointsFor - a.pointsFor || a.name.localeCompare(b.name));
  teamsOut.forEach((r, i) => { r.rank = i + 1; });

  const playersOut = [...playerRows.values()];
  for (const r of playersOut) {
    r.pointDiff = r.pointsFor - r.pointsAgainst;
    r.winPct = r.gamesPlayed ? r.wins / r.gamesPlayed : 0;
  }
  playersOut.sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.winPct !== a.winPct) return b.winPct - a.winPct;
    if (b.pointDiff !== a.pointDiff) return b.pointDiff - a.pointDiff;
    if (b.gamesPlayed !== a.gamesPlayed) return b.gamesPlayed - a.gamesPlayed;
    return a.name.localeCompare(b.name);
  });
  playersOut.forEach((r, i) => { r.rank = i + 1; });

  return { teams: teamsOut, players: playersOut, finalsCount: finals.length };
}

// ── Weekly auto-scheduler ─────────────────────────────────────────────────────

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function buildHistoryStats(historyMatches, teamIds) {
  const stats = new Map();
  for (const id of teamIds) stats.set(id, { played: 0, home: 0, away: 0, byes: 0 });
  const meetings = new Map();
  const weeksWithMatches = new Set();
  const playedTeamsByWeek = new Map();
  for (const m of historyMatches || []) {
    if (!stats.has(m.homeTeamId) || !stats.has(m.awayTeamId)) continue;
    const h = stats.get(m.homeTeamId);
    const a = stats.get(m.awayTeamId);
    h.played += 1; h.home += 1;
    a.played += 1; a.away += 1;
    const key = pairKey(m.homeTeamId, m.awayTeamId);
    meetings.set(key, (meetings.get(key) || 0) + 1);
    const wk = m.weekNumber;
    if (wk != null) {
      weeksWithMatches.add(wk);
      if (!playedTeamsByWeek.has(wk)) playedTeamsByWeek.set(wk, new Set());
      playedTeamsByWeek.get(wk).add(m.homeTeamId);
      playedTeamsByWeek.get(wk).add(m.awayTeamId);
    }
  }
  for (const [wk, teamSet] of playedTeamsByWeek) {
    if (!weeksWithMatches.has(wk)) continue;
    for (const id of teamIds) if (!teamSet.has(id)) stats.get(id).byes += 1;
  }
  return { stats, meetings };
}

// Minimum-rematch perfect matching on an even list of team ids.
// Exact bitmask DP for up to 16 teams; greedy for larger fields.
function pairParticipants(participants, meetings) {
  const n = participants.length;
  const meet = (i, j) => meetings.get(pairKey(participants[i], participants[j])) || 0;
  if (n === 0) return [];
  if (n > 16) {
    const remaining = participants.slice();
    const pairs = [];
    while (remaining.length >= 2) {
      let best = null;
      for (let i = 0; i < remaining.length; i += 1) {
        for (let j = i + 1; j < remaining.length; j += 1) {
          const cost = meetings.get(pairKey(remaining[i], remaining[j])) || 0;
          if (!best || cost < best.cost) best = { i, j, cost };
        }
      }
      pairs.push([remaining[best.i], remaining[best.j]]);
      remaining.splice(best.j, 1);
      remaining.splice(best.i, 1);
    }
    return pairs;
  }
  const full = (1 << n) - 1;
  const memo = new Map();
  function solve(mask) {
    if (mask === 0) return { cost: 0, pairs: [] };
    const hit = memo.get(mask);
    if (hit) return hit;
    let i = 0;
    while (!(mask & (1 << i))) i += 1;
    const rest = mask & ~(1 << i);
    let best = null;
    for (let j = i + 1; j < n; j += 1) {
      if (!(rest & (1 << j))) continue;
      const sub = solve(rest & ~(1 << j));
      const cost = sub.cost + meet(i, j);
      if (!best || cost < best.cost) best = { cost, pairs: [[participants[i], participants[j]], ...sub.pairs] };
    }
    memo.set(mask, best);
    return best;
  }
  return solve(full).pairs;
}

export function planWeekSchedule({ league, teams, players, week, historyMatches = [] }) {
  const playerMap = new Map(players.map((p) => [p.id, p]));
  const activeTeams = teams.filter((t) => t.active !== false);
  const allStats = buildHistoryStats(historyMatches, teams.map((t) => t.id));
  const teamById = new Map(teams.map((t) => [t.id, t]));

  const ineligible = [];
  const eligible = [];
  for (const team of activeTeams) {
    const { problems, available } = rosterProblemsForWeek(league, team, week, playerMap);
    if (problems.length) {
      ineligible.push({ teamId: team.id, teamName: team.name, reason: problems.join(' · ') });
    } else {
      eligible.push({ team, availableCount: available.length });
    }
  }

  const sortedTimes = [...league.timeSlots].sort();
  const courtList = league.courts;
  const slotList = [];
  for (let r = 0; r < sortedTimes.length; r += 1) {
    for (const court of courtList) slotList.push({ time: sortedTimes[r], court, round: r + 1 });
  }
  const totalSlots = slotList.length;
  const maxMatches = Math.min(totalSlots, Math.floor(eligible.length / 2));

  // Teams that have played the least go first; hash tie-break rotates byes deterministically.
  const rankTeam = (team) => {
    const s = allStats.stats.get(team.id) || { played: 0, byes: 0 };
    return { played: s.played, byes: s.byes, hash: hashString(`${week.weekNumber}:${team.id}`) };
  };
  const sorted = eligible.slice().sort((a, b) => {
    const ra = rankTeam(a.team);
    const rb = rankTeam(b.team);
    return ra.played - rb.played || rb.byes - ra.byes || ra.hash - rb.hash || a.team.name.localeCompare(b.team.name);
  });

  const slotLimited = Math.floor(eligible.length / 2) > totalSlots;
  let participants = [];
  const sitOuts = [];
  if (maxMatches === 0) {
    for (const e of sorted) sitOuts.push({ teamId: e.team.id, teamName: e.team.name, reason: 'Not enough eligible teams for a match' });
  } else if (slotLimited) {
    participants = sorted.slice(0, maxMatches * 2).map((e) => e.team.id);
    for (const e of sorted.slice(maxMatches * 2)) {
      sitOuts.push({ teamId: e.team.id, teamName: e.team.name, reason: 'No open court and time slot this week' });
    }
  } else if (sorted.length % 2 === 1) {
    const bye = sorted[sorted.length - 1];
    participants = sorted.slice(0, -1).map((e) => e.team.id);
    sitOuts.push({ teamId: bye.team.id, teamName: bye.team.name, reason: 'Bye week (odd number of teams)' });
  } else {
    participants = sorted.map((e) => e.team.id);
  }

  const rawPairs = pairParticipants(participants, allStats.meetings);

  // Spread home and away games fairly; ties rotate by week hash.
  const oriented = rawPairs.map(([a, b]) => {
    const sa = allStats.stats.get(a) || { home: 0, away: 0 };
    const sb = allStats.stats.get(b) || { home: 0, away: 0 };
    const da = sa.home - sa.away;
    const db = sb.home - sb.away;
    let homeId = a;
    let awayId = b;
    if (db < da) { homeId = b; awayId = a; }
    else if (da === db) {
      const rotate = (hashString(`${week.weekNumber}:${pairKey(a, b)}`) & 1) === 1;
      if (rotate) { homeId = b; awayId = a; }
    }
    return { homeTeamId: homeId, awayTeamId: awayId };
  });

  // Order matchups for court/time assignment: teams with the most games played so far go first.
  oriented.sort((x, y) => {
    const px = Math.max(allStats.stats.get(x.homeTeamId)?.played || 0, allStats.stats.get(x.awayTeamId)?.played || 0);
    const py = Math.max(allStats.stats.get(y.homeTeamId)?.played || 0, allStats.stats.get(y.awayTeamId)?.played || 0);
    if (px !== py) return px - py;
    return pairKey(x.homeTeamId, x.awayTeamId).localeCompare(pairKey(y.homeTeamId, y.awayTeamId));
  });

  const planned = oriented.map((m, i) => ({
    ...m,
    weekNumber: week.weekNumber,
    round: slotList[i].round,
    court: slotList[i].court,
    time: slotList[i].time,
  }));

  // A sanity guard: every scheduled team must have enough available players.
  for (const m of planned) {
    for (const id of [m.homeTeamId, m.awayTeamId]) {
      const t = teamById.get(id);
      const entry = eligible.find((e) => e.team.id === id);
      if (!t || !entry) throw new Error(`Scheduler produced an ineligible team (${id}).`);
    }
  }

  const summary = {
    weekNumber: week.weekNumber,
    generatedAt: Date.now(),
    matchCount: planned.length,
    roundsUsed: new Set(planned.map((m) => m.round)).size,
    ineligible,
    sitOuts,
    openSlots: Math.max(0, totalSlots - planned.length),
    slots: totalSlots,
  };
  return { planned, summary };
}

// ── API shape helpers ────────────────────────────────────────────────────────

export function cleanLeagueOut(item) {
  const ppg = playersPerGameFor(item.gameType);
  return {
    id: item.id || null,
    name: item.name, season: item.season || '', venue: item.venue || '',
    startDate: item.startDate, weeks: item.weeks,
    status: item.status === 'archived' ? 'archived' : 'active',
    endedAt: item.endedAt || null,
    champion: item.champion ? JSON.parse(JSON.stringify(item.champion)) : null,
    gameType: item.gameType, playersPerGame: ppg,
    gamesPerMatch: item.gamesPerMatch, pointsToWin: item.pointsToWin, winBy: item.winBy,
    scoringType: item.scoringType,
    winPoints: item.winPoints, drawPoints: item.drawPoints, lossPoints: item.lossPoints,
    minRosterSize: item.minRosterSize, maxRosterSize: item.maxRosterSize,
    minAvailablePerTeam: item.minAvailablePerTeam, maxSubsPerWeek: item.maxSubsPerWeek,
    courts: item.courts || [], timeSlots: item.timeSlots || [],
    createdAt: item.createdAt || null, updatedAt: item.updatedAt || null,
  };
}

export function buildState(items, { isAdmin = false, storage = 'unknown', now = Date.now() } = {}) {
  const leagueItem = items.find((i) => i.type === 'league') || null;
  if (!leagueItem) {
    return {
      league: null, players: [], teams: [], weeks: [], matches: [],
      standings: { teams: [], players: [], finalsCount: 0 },
      activity: [], meta: { storage, generatedAt: now, isAdmin: !!isAdmin },
    };
  }
  const league = cleanLeagueOut(leagueItem);
  const rawPlayers = items.filter((i) => i.type === 'player').map((i) => ({ ...i }));
  const rawTeams = items.filter((i) => i.type === 'team').map((i) => ({ ...i, roster: [...(i.roster || [])] }))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  const rawWeeks = items.filter((i) => i.type === 'week').map((i) => ({ ...i }))
    .sort((a, b) => a.weekNumber - b.weekNumber);
  const weekByNumber = new Map(rawWeeks.map((w) => [w.weekNumber, w]));
  const rawMatches = items.filter((i) => i.type === 'match').map((i) => ({ ...i }));

  const teamOfPlayer = new Map();
  for (const t of rawTeams) for (const id of t.roster || []) teamOfPlayer.set(id, t.id);

  const players = rawPlayers.map((p) => {
    const out = {
      id: p.id, name: p.name, dupr: p.dupr ?? null, gender: p.gender || '',
      active: p.active !== false, teamId: teamOfPlayer.get(p.id) || null,
      createdAt: p.createdAt || null, updatedAt: p.updatedAt || null,
    };
    if (isAdmin) {
      out.email = p.email || '';
      out.phone = p.phone || '';
      out.notes = p.notes || '';
    }
    return out;
  }).sort((a, b) => a.name.localeCompare(b.name));

  const teams = rawTeams.map((t) => ({
    id: t.id, name: t.name, color: t.color, captainId: t.captainId || null,
    roster: [...(t.roster || [])], active: t.active !== false,
    createdAt: t.createdAt || null, updatedAt: t.updatedAt || null,
  }));

  const weeks = rawWeeks.map((w) => ({
    weekNumber: w.weekNumber, date: w.date,
    availability: { ...(w.availability || {}) },
    subs: (w.subs || []).map((s) => ({ ...s })),
    scheduleSummary: w.scheduleSummary ? JSON.parse(JSON.stringify(w.scheduleSummary)) : null,
    createdAt: w.createdAt || null, updatedAt: w.updatedAt || null,
  }));

  const timeRound = new Map([...(league.timeSlots || [])].sort().map((t, i) => [t, i + 1]));
  const matches = rawMatches.map((m) => {
    const wk = weekByNumber.get(m.weekNumber);
    return {
      id: m.id, weekNumber: m.weekNumber, date: wk?.date || null,
      court: m.court, time: m.time,
      round: timeRound.get(m.time) || (Number.isInteger(m.round) ? m.round : null),
      homeTeamId: m.homeTeamId, awayTeamId: m.awayTeamId,
      status: m.status === 'final' ? 'final' : 'scheduled',
      games: Array.isArray(m.games) ? m.games.map((g) => ({
        homePlayers: [...(g.homePlayers || [])], awayPlayers: [...(g.awayPlayers || [])],
        homeScore: Number.isInteger(g.homeScore) ? g.homeScore : 0,
        awayScore: Number.isInteger(g.awayScore) ? g.awayScore : 0,
      })) : [],
      createdAt: m.createdAt || null, updatedAt: m.updatedAt || null, finalizedAt: m.finalizedAt || null,
    };
  }).sort((a, b) =>
    a.weekNumber - b.weekNumber || String(a.time).localeCompare(String(b.time)) ||
    String(a.court).localeCompare(String(b.court)) || (a.createdAt || 0) - (b.createdAt || 0));

  // Standings work from week-joined records; scheduler helper needs only weekNumber.
  const standings = computeStandings(league, rawTeams, rawPlayers, rawMatches.map((m) => ({
    ...m, weekNumber: m.weekNumber, finalizedAt: m.finalizedAt, updatedAt: m.updatedAt,
  })));

  return {
    league, players, teams, weeks, matches, standings,
    activity: (leagueItem.activity || []).slice(0, 60),
    meta: { storage, generatedAt: now, isAdmin: !!isAdmin },
  };
}

// Normalize raw games payload from clients before validation.
export function sanitizeGamesInput(games) {
  if (games == null) return [];
  if (!Array.isArray(games)) throw new ApiError(400, 'Games must be a list.');
  if (games.length > 7) throw new ApiError(400, 'Too many games in a match.');
  return games.map((g) => {
    if (!g || typeof g !== 'object') throw new ApiError(400, 'Each game must be an object.');
    const players = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x)) : []);
    const score = (v) => (v == null || v === '' ? 0 : Number(v));
    const hs = score(g.homeScore);
    const as = score(g.awayScore);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) throw new ApiError(400, 'Scores must be numbers.');
    return {
      homePlayers: players(g.homePlayers), awayPlayers: players(g.awayPlayers),
      homeScore: Math.trunc(hs), awayScore: Math.trunc(as),
    };
  });
}
