// Statistiques : une seule définition des entretiens, nouvelles mesures, lecture sans IA, commentaire IA sans chiffre inventé, aucun appel à l'affichage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveQuietDays } from '../src/nouvelles.js';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as S from '../src/suggestions.js';
import { computeAnalytics } from '../src/analytics.js';
import { interviewDates, periodStats, sentIn } from '../src/stats.js';
import { reviewIndicators } from '../src/planning.js';
import { readings, statFacts, onlyKnownNumbers, commentStats, savedComment } from '../src/analytics-lecture.js';
import { listApplications, filterApplications } from '../src/suivi-data.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const NOW = new Date('2026-10-28T12:00:00.000Z');
let n = 0;
function add(ctx, { at = '2026-10-01T10:00:00.000Z', status = 'APPLIED', response = null, source = 'francetravail', raw = null } = {}) {
  const id = saveOffer(ctx.db, offerBase({ title: `Chargé de communication ${++n}`, company: `Société ${n}`, url: `https://t/st${n}`, source, sourceId: `ST${n}`, ...(raw ? { raw } : {}) })).id;
  ctx.db.prepare('UPDATE applications SET status = ?, applied_at = ?, response_at = ? WHERE job_id = ?').run(status, at, response, id);
  return id;
}
const appId = (ctx, id) => A.getApplicationByJob(ctx.db, id).id;
const mail = (ctx, id, category, at = '2026-10-10T08:00:00.000Z') => Number(ctx.db.prepare("INSERT INTO email_events (application_id, direction, subject, received_at, category, processed_at) VALUES (?,'in','s',?,?,?)").run(appId(ctx, id), at, category, at).lastInsertRowid);

test('entretien : une seule définition partout, sans double comptage', async () => {
  const ctx = await seededCtx();
  const a = add(ctx); const b = add(ctx, { status: 'INTERVIEW', response: '2026-10-09T08:00:00.000Z' }); const c = add(ctx); add(ctx);
  mail(ctx, a, 'INTERVIEW'); // invitation reçue
  A.recordTracking(ctx, a, { kind: 'entretien', at: '2026-11-20T10:00' }); // puis rendez-vous saisi : toujours un seul entretien
  const ev = mail(ctx, c, 'INTERVIEW');
  ctx.db.prepare("INSERT INTO status_suggestions (application_id, email_event_id, from_status, to_status, state, created_at) VALUES (?,?,'APPLIED','INTERVIEW','pending','2026-10-10')").run(appId(ctx, c), ev);
  const d = interviewDates(ctx.db);
  assert.deepEqual([...d.keys()].sort(), [appId(ctx, a), appId(ctx, b)].sort(), 'une invitation non confirmée ne compte pas encore');
  assert.equal(d.get(appId(ctx, a)), '2026-10-10T08:00:00.000Z', 'date où il a été obtenu');
  assert.equal(computeAnalytics(ctx.db, { now: NOW }).totals.interviews, 2);
  assert.equal(periodStats(ctx.db, ctx.config, 'mois', NOW).interviews, 2);
  assert.equal(reviewIndicators(ctx.db, 'month', '2026-10').interviews, 2);
  S.acceptSuggestion(ctx, S.pendingSuggestions(ctx.db)[0].id);
  assert.equal(computeAnalytics(ctx.db, { now: NOW }).totals.interviews, 3);
});

test('entretien ou refus détecté par erreur : une correction le retire des statistiques', async () => {
  const ctx = await seededCtx();
  const id = add(ctx); const ref = add(ctx);
  A.setStatus(ctx, id, 'INTERVIEW');
  assert.equal(computeAnalytics(ctx.db).totals.interviews, 1);
  A.correctStatus(ctx, id, 'APPLIED');
  assert.equal(computeAnalytics(ctx.db).totals.interviews, 0);
  mail(ctx, ref, 'REFUSAL');
  A.setStatus(ctx, ref, 'REJECTED');
  assert.equal(computeAnalytics(ctx.db).totals.rejections, 1);
  A.undoRefusal(ctx, ref);
  assert.equal(computeAnalytics(ctx.db).totals.rejections, 0);
});

test('semaine, mois, sans réponse, évolution, sources et avertissements', async () => {
  const ctx = await seededCtx();
  add(ctx, { at: '2026-10-27T09:00:00.000Z' }); // mardi de cette semaine
  add(ctx, { at: '2026-10-19T09:00:00.000Z' }); // 9 jours
  add(ctx, { at: '2026-10-10T09:00:00.000Z', source: 'alert:linkedin' }); // 18 jours
  add(ctx, { at: '2026-08-15T09:00:00.000Z', source: 'alert:linkedin' }); // 74 jours
  add(ctx, { at: '2026-08-15T09:00:00.000Z', response: '2026-09-02T09:00:00.000Z', source: 'alert:linkedin' }); // a répondu
  add(ctx, { at: '2026-08-15T09:00:00.000Z', status: 'CLOSED' }); // clôturée : n'attend plus rien
  const a = computeAnalytics(ctx.db, { now: NOW });
  assert.deepEqual(a.sent, { week: 1, month: 3 });
  assert.equal(sentIn(ctx.db, 'semaine', NOW), 1);
  assert.deepEqual(a.noResponse, { 7: 3, 14: 2, 30: 1 });
  assert.deepEqual(a.monthly.map((m) => [m.month, m.applied, m.responses]), [['2026-08', 3, 0], ['2026-09', 0, 1], ['2026-10', 3, 0]], 'mois vide compris');
  const li = a.bySource.find((g) => g.label === 'LinkedIn');
  assert.deepEqual([li.applications, li.responses, li.responseRate], [3, 1, 33.3]);
  assert.ok(a.cautions.some((c) => /6 candidatures/.test(c)));
  assert.ok(a.cautions.some((c) => /1 réponse seulement/.test(c)));
  assert.equal(a.mature.applications, 4);
  const rows = listApplications(ctx.db, NOW);
  for (const d of ['7', '14', '30']) assert.equal(filterApplications(rows, { sansReponse: d }, NOW).length, a.noResponse[d], `la liste filtrée correspond au chiffre (${d} jours)`);
  assert.equal(filterApplications(rows, { sansReponse: '1' }, NOW).length, 4, 'ancien filtre enregistré : inchangé');
});

test('commentaire IA : chiffres vérifiés, phrase inventée écartée, conservé puis signalé périmé', async () => {
  const ctx = await seededCtx();
  for (let i = 0; i < 6; i++) add(ctx, { response: i < 2 ? '2026-10-05T10:00:00.000Z' : null });
  let calls = 0; let sent = '';
  ctx.llm = { available: true, json: async (q) => { calls++; sent = q.content; return { constats: ['Vous avez reçu 2 réponses pour 6 candidatures.', 'Votre taux dépasse la moyenne nationale de 12 %.', 'Vos réponses ont doublé.', 'Gardez ce rythme.'] }; } };
  const a = computeAnalytics(ctx.db, { now: NOW });
  const c = await commentStats(ctx, a);
  assert.deepEqual(c.lines, ['Vous avez reçu 2 réponses pour 6 candidatures.', 'Gardez ce rythme.']);
  assert.equal(calls, 1);
  assert.ok(!/Société/.test(sent), 'aucun nom d’entreprise transmis');
  assert.equal(savedComment(ctx.db, a).stale, false);
  add(ctx);
  assert.equal(savedComment(ctx.db, computeAnalytics(ctx.db, { now: NOW })).stale, true);
  assert.equal(onlyKnownNumbers('Le taux est de 33,3 %.', statFacts(a)), true);
  assert.equal(onlyKnownNumbers('Le taux est de 34 %.', statFacts(a)), false);
  ctx.llm = null;
  await assert.rejects(commentStats(ctx, a), /Aucune IA/);
});

test('page Analyse : aucun appel à l’IA à l’affichage, liens vers les listes, commentaire sur clic', async () => {
  const ctx = await seededCtx();
  for (let i = 0; i < 5; i++) add(ctx, { at: '2026-08-01T10:00:00.000Z' });
  add(ctx, { at: '2026-08-01T10:00:00.000Z', source: 'hellowork' }); // deux sites : la comparaison a un sens
  saveQuietDays(ctx.db, '0'); // garder ces anciennes candidatures dans le suivi
  let calls = 0;
  ctx.llm = { available: true, json: async () => { calls++; return { constats: ['Vous avez envoyé 6 candidatures.'] }; } };
  assert.ok(readings(computeAnalytics(ctx.db)).length);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const get = async (p) => (await fetch(srv.url + p)).text();
    let page = await get('/analytics');
    await get('/analytics?vue=ameliorations');
    assert.equal(calls, 0);
    for (const t of ['Évolution mensuelle', 'Par source', 'class="an-bars"', 'sansReponse=30', 'À lire avec prudence', 'Demander un commentaire']) assert.ok(page.includes(t), t);
    assert.match(await get('/candidatures?vue=liste&sansReponse=30'), /<b>6<\/b> candidatures : sans réponse depuis 30 jours ou plus/);
    await fetch(srv.url + '/analytics/commentaire', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.equal(calls, 1);
    page = await get('/analytics');
    assert.match(page, /Vous avez envoyé 6 candidatures\./);
    assert.equal(calls, 1);
  } finally { srv.server.close(); }
});
