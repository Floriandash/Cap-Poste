import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { statsRange, periodStats, homeCounters, headlineStats } from '../src/stats.js';

const mk = (ctx, k, score = 0) => { const id = saveOffer(ctx.db, offerBase({ sourceId: k, title: `Poste ${k}`, company: `Société ${k}` })).id; ctx.db.prepare('UPDATE applications SET match_score = ? WHERE job_id = ?').run(score, id); return id; };

test('périodes des statistiques : jour, semaine depuis lundi, mois depuis le 1er', () => {
  const now = new Date('2026-10-29T10:00:00Z'); // jeudi
  assert.deepEqual(statsRange('jour', now), { from: '2026-10-29', to: '2026-10-30' });
  assert.deepEqual(statsRange('semaine', now), { from: '2026-10-26', to: '2026-11-02' });
  assert.deepEqual(statsRange('mois', now), { from: '2026-10-01', to: '2026-11-01' });
});

test('indicateurs de l’accueil : seuls les envois réels comptent pour l’objectif du jour', async () => {
  const ctx = await seededCtx({});
  ctx.config.scoreReview = 60;
  ctx.config.scoreGood = 80;
  const today = new Date().toISOString();
  const a = mk(ctx, 'a', 90); const b = mk(ctx, 'b', 85); mk(ctx, 'c', 70); mk(ctx, 'd', 10);
  A.setStatus(ctx, a, 'REVIEW');
  A.recordExternalApplication(ctx, b, { at: today });
  const h = headlineStats(ctx.db, ctx.config);
  assert.equal(h.appliedToday, 1, 'ni offres trouvées, ni dossiers préparés ne comptent');
  assert.equal(h.dailyGoal, 10);
  const day = periodStats(ctx.db, ctx.config, 'jour');
  assert.deepEqual({ found: day.found, good: day.good, sent: day.sent, responses: day.responses }, { found: 4, good: 2, sent: 1, responses: 0 });
  assert.equal(periodStats(ctx.db, ctx.config, 'mois').sent, 1);
  // une candidature envoyée il y a 40 jours : hors de la semaine et du mois
  const old = mk(ctx, 'old', 90);
  A.recordExternalApplication(ctx, old, { at: new Date(Date.now() - 40 * 86400_000).toISOString() });
  assert.equal(periodStats(ctx.db, ctx.config, 'mois').sent, 1);
  assert.equal(periodStats(ctx.db, ctx.config, 'jour').sent, 1);
  // entretien : compté sur la période où il est enregistré
  A.recordTracking(ctx, b, { kind: 'entretien', at: '2099-01-01T10:00' });
  assert.equal(periodStats(ctx.db, ctx.config, 'jour').interviews, 1);
});

test('« À faire maintenant » : examiner, préparer, prêtes, relances en retard et à venir, entretiens', async () => {
  const ctx = await seededCtx({});
  ctx.config.scoreReview = 60;
  const day = (n) => new Date(Date.now() + n * 86400_000).toISOString();
  mk(ctx, 'e1', 75); mk(ctx, 'e2', 61); mk(ctx, 'faible', 5);
  const prep = mk(ctx, 'prep', 70); A.setStatus(ctx, prep, 'REVIEW');
  const ready = mk(ctx, 'ready', 70); A.setStatus(ctx, ready, 'REVIEW'); A.setStatus(ctx, ready, 'READY');
  const late = mk(ctx, 'late', 70); A.recordExternalApplication(ctx, late, { at: day(-10) });
  knownContact(ctx, late);
  const soon = mk(ctx, 'soon', 70); A.recordExternalApplication(ctx, soon, { at: day(-4) });
  knownContact(ctx, soon);
  const later = mk(ctx, 'later', 70); A.recordExternalApplication(ctx, later, { at: day(-1) });
  knownContact(ctx, later);
  const itw = mk(ctx, 'itw', 70); A.recordExternalApplication(ctx, itw, { at: day(-3) }); A.recordTracking(ctx, itw, { kind: 'entretien', at: '2099-01-10T10:00' });
  assert.deepEqual(homeCounters(ctx.db, ctx.config), { examiner: 2, preparer: 1, pretes: 1, relancesRetard: 1, relancesAvenir: 2, entretiens: 1 });
  A.recordTracking(ctx, late, { kind: 'relance', at: new Date().toISOString().slice(0, 10) });
  assert.equal(homeCounters(ctx.db, ctx.config).relancesRetard, 0, 'une relance faite repousse le prochain rappel');
});
