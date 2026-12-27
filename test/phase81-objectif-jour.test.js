import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from '../src/config.js';
import { headlineStats } from '../src/stats.js';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';

test('objectif du jour : 10 candidatures par défaut, réglable ; compte les envois d’aujourd’hui seulement', async () => {
  assert.equal(buildConfig({}).dailyGoal, 10);
  assert.equal(buildConfig({ DAILY_APPLICATION_GOAL: '6' }).dailyGoal, 6);
  const ctx = await seededCtx({});
  const a = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication A', sourceId: 'g1', url: 'https://t.example/g1' })).id;
  const b = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication B', sourceId: 'g2', url: 'https://t.example/g2' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date().toISOString(), a);
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run('2020-01-02T10:00:00.000Z', b);
  const s = headlineStats(ctx.db, ctx.config);
  assert.equal(s.dailyGoal, 10);
  assert.equal(s.appliedToday, 1, 'seule la candidature envoyée aujourd’hui compte');
});

test('objectif du jour : réglable dans les Réglages web (prioritaire sur DAILY_APPLICATION_GOAL)', async () => {
  const { normalizeSearch } = await import('../src/search-config.js');
  const ctx = await seededCtx({});
  ctx.config.search = normalizeSearch({ ...ctx.config.search, dailyGoal: 7 });
  assert.equal(headlineStats(ctx.db, ctx.config).dailyGoal, 7);
});
