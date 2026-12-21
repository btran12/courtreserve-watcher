/* DinkLeague lineup planner — pure helper shared by the app and unit tests.
 *
 * Doubles suggestion goals:
 *  - every teammate pairs with every other teammate before any partnership repeats;
 *  - player appearances stay balanced across the match's games;
 *  - the two teams' pairings are matched up in a random order.
 * Singles simply rotates the least-used players. Existing picks are kept, and
 * only empty spots / missing partners are filled around them.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DinkLineups = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function randInt(n, random) {
    if (n <= 1) return 0;
    const r = Number(random());
    const i = Math.floor((Number.isFinite(r) ? r : 0) * n);
    return Math.max(0, Math.min(n - 1, i));
  }

  function shuffle(list, random) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = randInt(i + 1, random);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function pairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  function cleanIds(list) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      if (raw == null || raw === '') continue;
      const id = String(raw);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  // Plan the lineups for one team across a match's games.
  // existingLineups: array of already-picked player id arrays (may include holes).
  function planSideLineups(pool, gameCount, playersPerGame, existingLineups, random) {
    const randomFn = typeof random === 'function' ? random : Math.random;
    const ppg = Number(playersPerGame) === 1 ? 1 : 2;
    const poolIds = cleanIds(pool);
    const inPool = new Set(poolIds);
    const count = Math.max(0, Number(gameCount) || 0);
    const lineups = [];
    for (let i = 0; i < count; i += 1) {
      const src = existingLineups && Array.isArray(existingLineups[i]) ? existingLineups[i] : [];
      lineups.push(cleanIds(src));
    }
    if (!poolIds.length) return lineups;

    const counts = new Map();
    for (const id of poolIds) counts.set(id, 0);
    const bump = (id) => counts.set(id, (counts.get(id) || 0) + 1);
    for (const arr of lineups) for (const id of arr) bump(id);

    const pickLeastUsed = (candidates) => {
      const min = Math.min(...candidates.map((id) => counts.get(id) || 0));
      const best = candidates.filter((id) => (counts.get(id) || 0) === min);
      return best[randInt(best.length, randomFn)];
    };

    // Singles (or a short-handed roster): just rotate the least-used players.
    if (ppg === 1 || poolIds.length < ppg) {
      for (const arr of lineups) {
        while (arr.length < ppg) {
          const candidates = poolIds.filter((id) => !arr.includes(id));
          if (!candidates.length) break;
          const pick = pickLeastUsed(candidates);
          arr.push(pick);
          bump(pick);
        }
      }
      return lineups;
    }

    // Partnerships already entered manually count as used, so suggestions avoid repeating them.
    const usedPairs = new Set();
    for (const arr of lineups) {
      if (arr.length === 2 && inPool.has(arr[0]) && inPool.has(arr[1])) {
        usedPairs.add(pairKey(arr[0], arr[1]));
      }
    }

    const allPairs = () => {
      const pairs = [];
      for (let i = 0; i < poolIds.length; i += 1) {
        for (let j = i + 1; j < poolIds.length; j += 1) {
          pairs.push([poolIds[i], poolIds[j], pairKey(poolIds[i], poolIds[j])]);
        }
      }
      return pairs;
    };

    const pickEmptyPair = () => {
      let pairs = allPairs().filter((p) => !usedPairs.has(p[2]));
      if (!pairs.length) {
        // Every possible partnership has been used — start a fresh round.
        usedPairs.clear();
        pairs = allPairs();
      }
      let bestScore = Infinity;
      let best = [];
      for (const p of pairs) {
        const score = (counts.get(p[0]) + 1) ** 2 + (counts.get(p[1]) + 1) ** 2;
        if (score < bestScore) {
          bestScore = score;
          best = [p];
        } else if (score === bestScore) {
          best.push(p);
        }
      }
      return best[randInt(best.length, randomFn)];
    };

    const pickPartnerFor = (playerId) => {
      const candidates = poolIds.filter((id) => id !== playerId);
      if (!candidates.length) return null;
      let fresh = candidates.filter((id) => !usedPairs.has(pairKey(playerId, id)));
      if (!fresh.length) {
        // This player has partnered with the whole roster — allow repeats again.
        usedPairs.clear();
        fresh = candidates;
      }
      return pickLeastUsed(fresh);
    };

    for (const arr of lineups) {
      while (arr.length < ppg) {
        if (arr.length === 0) {
          const [a, b, key] = pickEmptyPair();
          arr.push(a, b);
          bump(a);
          bump(b);
          usedPairs.add(key);
        } else if (arr.length === 1) {
          const a = arr[0];
          const b = pickPartnerFor(a);
          if (b == null) break;
          arr.push(b);
          bump(b);
          if (inPool.has(a)) usedPairs.add(pairKey(a, b));
        } else {
          break;
        }
      }
    }
    return lineups;
  }

  // Plan both sides of a match. Away pairings are shuffled across games that did
  // not already have away picks, so the home and away partnerships meet randomly.
  function planMatchLineups(options) {
    const opts = options || {};
    const randomFn = typeof opts.random === 'function' ? opts.random : Math.random;
    const count = Math.max(
      0,
      Number(opts.gameCount) || (Array.isArray(opts.homeExisting) ? opts.homeExisting.length : 0),
    );
    const home = planSideLineups(opts.homePool, count, opts.playersPerGame, opts.homeExisting, randomFn);
    const away = planSideLineups(opts.awayPool, count, opts.playersPerGame, opts.awayExisting, randomFn);
    const flexible = [];
    for (let i = 0; i < count; i += 1) {
      const hadPick = opts.awayExisting && Array.isArray(opts.awayExisting[i]) && opts.awayExisting[i].length > 0;
      if (!hadPick) flexible.push(i);
    }
    if (flexible.length > 1) {
      const shuffled = shuffle(flexible.map((i) => away[i]), randomFn);
      flexible.forEach((gameIndex, k) => {
        away[gameIndex] = shuffled[k];
      });
    }
    return { home, away };
  }

  return { planSideLineups, planMatchLineups };
});
