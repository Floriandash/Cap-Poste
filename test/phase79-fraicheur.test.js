import test from 'node:test';
import assert from 'node:assert/strict';
import { freshnessOf, freshnessRank, FRESHNESS_TIERS } from '../src/freshness.js';

const NOW = new Date('2026-10-14T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

test('paliers : 0-7 jours priorité maximale, 8-14 très intéressant, 15-30 à examiner, au-delà ancienne', () => {
  assert.equal(freshnessOf(daysAgo(0), NOW).key, 'maximale');
  assert.equal(freshnessOf(daysAgo(7), NOW).key, 'maximale');
  assert.equal(freshnessOf(daysAgo(8), NOW).key, 'tres-interessant');
  assert.equal(freshnessOf(daysAgo(14), NOW).key, 'tres-interessant');
  assert.equal(freshnessOf(daysAgo(15), NOW).key, 'a-examiner');
  assert.equal(freshnessOf(daysAgo(30), NOW).key, 'a-examiner');
  assert.equal(freshnessOf(daysAgo(31), NOW).key, 'ancienne');
  assert.equal(freshnessOf(daysAgo(20), NOW).days, 20);
  assert.equal(freshnessOf(daysAgo(20), NOW).action, 'À examiner');
  assert.match(freshnessOf(daysAgo(3), NOW).advice, /postulez rapidement/);
});

test('date inconnue ou invalide : pas de palier, classée en dernier', () => {
  assert.equal(freshnessOf(null, NOW), null);
  assert.equal(freshnessOf('pas une date', NOW), null);
  assert.equal(freshnessRank(null, NOW), FRESHNESS_TIERS.length);
  assert.ok(freshnessRank(daysAgo(40), NOW) < freshnessRank(null, NOW));
});

test('tri : une annonce d’un palier plus récent passe toujours avant, quel que soit le score', () => {
  const rows = [
    { id: 1, published_at: daysAgo(20), match_score: 95 },
    { id: 2, published_at: daysAgo(3), match_score: 60 },
    { id: 3, published_at: daysAgo(10), match_score: 80 },
    { id: 4, published_at: daysAgo(5), match_score: 70 },
  ];
  const sorted = [...rows].sort((x, y) => freshnessRank(x.published_at, NOW) - freshnessRank(y.published_at, NOW) || (y.match_score ?? 0) - (x.match_score ?? 0));
  assert.deepEqual(sorted.map((r) => r.id), [4, 2, 3, 1], '0-7 j (meilleur score d’abord), puis 8-14 j, puis 15-30 j');
});
