import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { planSideLineups, planMatchLineups } = require('../web/lineups.js');

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sortIds = (ids) => ids.slice().sort();
const pairKey = (ids) => sortIds(ids).join('|');
const appearanceCounts = (lineups, roster) => {
  const counts = new Map(roster.map((id) => [id, 0]));
  for (const lineup of lineups) for (const id of lineup) counts.set(id, (counts.get(id) || 0) + 1);
  return counts;
};

test('doubles: enough games covers every teammate partnership exactly once', () => {
  const roster = ['a', 'b', 'c', 'd'];
  const plan = planSideLineups(roster, 6, 2, [], seeded(7));
  assert.equal(plan.length, 6);
  for (const lineup of plan) {
    assert.equal(lineup.length, 2);
    assert.equal(new Set(lineup).size, 2, 'no player partners themselves');
    assert.ok(lineup.every((id) => roster.includes(id)));
  }
  const keys = plan.map(pairKey);
  assert.equal(new Set(keys).size, 6, 'all 6 partnerships are unique');
  for (const n of appearanceCounts(plan, roster).values()) assert.equal(n, 3);

  const odd = planSideLineups(['a', 'b', 'c'], 3, 2, [], seeded(3));
  assert.equal(new Set(odd.map(pairKey)).size, 3);
  for (const n of appearanceCounts(odd, ['a', 'b', 'c']).values()) assert.equal(n, 2);

  const five = planSideLineups(['a', 'b', 'c', 'd', 'e'], 10, 2, [], seeded(11));
  assert.equal(new Set(five.map(pairKey)).size, 10);
  for (const n of appearanceCounts(five, ['a', 'b', 'c', 'd', 'e']).values()) assert.equal(n, 4);
});

test('doubles: short matches use fresh partnerships and balance appearances', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const roster = ['a', 'b', 'c', 'd'];
    const plan = planSideLineups(roster, 3, 2, [], seeded(seed));
    assert.equal(plan.length, 3);
    assert.equal(new Set(plan.map(pairKey)).size, 3, 'no repeated partnership before a full round');
    for (const lineup of plan) assert.equal(new Set(lineup).size, 2);
    const counts = [...appearanceCounts(plan, roster).values()];
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `balanced appearances (seed ${seed})`);
  }

  const six = planSideLineups(['a', 'b', 'c', 'd', 'e', 'f'], 3, 2, [], seeded(5));
  assert.equal(new Set(six.map(pairKey)).size, 3);
  for (const n of appearanceCounts(six, ['a', 'b', 'c', 'd', 'e', 'f']).values()) assert.equal(n, 1);

  for (let seed = 1; seed <= 20; seed += 1) {
    const roster = ['a', 'b', 'c', 'd', 'e'];
    const plan = planSideLineups(roster, 3, 2, [], seeded(seed));
    assert.equal(new Set(plan.map(pairKey)).size, 3);
    const counts = [...appearanceCounts(plan, roster).values()];
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `balanced appearances (seed ${seed})`);
  }
});

test('doubles: a fresh partner round starts only after all partnerships are used', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const roster = ['a', 'b', 'c', 'd'];
    const plan = planSideLineups(roster, 7, 2, [], seeded(seed));
    const keys = plan.map(pairKey);
    assert.equal(new Set(keys.slice(0, 6)).size, 6, 'first six games cover all 6 pairs');
    assert.ok(new Set(keys).size === 6, 'seventh game repeats from the new round');
    const counts = [...appearanceCounts(plan, roster).values()];
    assert.equal(Math.max(...counts), 4);
    assert.equal(Math.min(...counts), 3);

    const pairOfTwo = planSideLineups(['a', 'b'], 4, 2, [], seeded(seed));
    assert.deepEqual(pairOfTwo, [['a', 'b'], ['a', 'b'], ['a', 'b'], ['a', 'b']]);
  }
});

test('manual picks are preserved and new suggestions avoid repeating them', () => {
  const existing = [['a', 'b'], ['a'], [], []];
  const plan = planSideLineups(['a', 'b', 'c', 'd'], 4, 2, existing, seeded(2));
  assert.deepEqual(plan[0], ['a', 'b']);
  assert.equal(plan[1][0], 'a');
  assert.equal(plan[1].length, 2);
  assert.notEqual(plan[1][1], 'b', 'the existing a+b pairing is not repeated');
  assert.equal(new Set(plan.map(pairKey)).size, 4);
  for (const lineup of plan) assert.equal(lineup.length, 2);
  const counts = [...appearanceCounts(plan, ['a', 'b', 'c', 'd']).values()];
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
  assert.deepEqual(existing, [['a', 'b'], ['a'], [], []], 'input is not mutated');
});

test('singles rotates every player before repeating', () => {
  const roster = ['a', 'b', 'c', 'd'];
  for (let seed = 1; seed <= 10; seed += 1) {
    const plan = planSideLineups(roster, 6, 1, [], seeded(seed));
    const flat = plan.map((l) => l[0]);
    assert.equal(new Set(flat.slice(0, 4)).size, 4, 'first four games use all four players');
    const counts = [...appearanceCounts(plan, roster).values()];
    assert.equal(Math.max(...counts), 2);
    assert.equal(Math.min(...counts), 1);
  }
});

test('pairings and cross-team matchups vary with the random source', () => {
  const homeRoster = ['a', 'b', 'c', 'd'];
  const awayRoster = ['w', 'x', 'y', 'z'];
  const homeSets = new Set();
  const signatures = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const random = seeded(seed);
    const homePlan = planSideLineups(homeRoster, 3, 2, [], random);
    homeSets.add(homePlan.map(pairKey).sort().join(','));
    const plans = planMatchLineups({
      homePool: homeRoster, awayPool: awayRoster,
      homeExisting: [[], [], []], awayExisting: [[], [], []],
      gameCount: 3, playersPerGame: 2, random: seeded(seed),
    });
    assert.equal(new Set(plans.home.map(pairKey)).size, 3);
    assert.equal(new Set(plans.away.map(pairKey)).size, 3);
    signatures.add(plans.home.map((pair, i) => `${pairKey(pair)}v${pairKey(plans.away[i])}`).join(','));
  }
  assert.ok(homeSets.size > 1, 'partnership selection is randomized');
  assert.ok(signatures.size > 5, 'which pairs meet across teams is randomized');
});

test('match planning keeps existing away picks in their game and matches empty slots randomly', () => {
  const homeExisting = [['a', 'b'], [], []];
  const awayExisting = [[], ['x', 'y'], []];
  const plans = planMatchLineups({
    homePool: ['a', 'b', 'c', 'd'], awayPool: ['w', 'x', 'y', 'z'],
    homeExisting, awayExisting, gameCount: 3, playersPerGame: 2, random: seeded(9),
  });
  assert.deepEqual(plans.home[0], ['a', 'b']);
  assert.deepEqual(plans.away[1], ['x', 'y']);
  for (const side of [plans.home, plans.away]) {
    for (const lineup of side) assert.equal(new Set(lineup).size, 2);
  }
});

test('empty or short rosters do not crash and lineups never duplicate a player in a game', () => {
  assert.deepEqual(planSideLineups([], 3, 2, [['a', 'b'], ['a'], []], seeded(1)), [['a', 'b'], ['a'], []]);
  const one = planSideLineups(['a'], 2, 2, [], seeded(1));
  assert.deepEqual(one, [['a'], ['a']]);
});
