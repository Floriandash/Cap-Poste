import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { addTask, getTask, setTaskDone, OrganisationError } from '../src/organisation.js';
import { mondayOf, isoWeek, reviewBounds, planningWeek, moveTask, saveWeekPlan, getReview, saveReview, reviewIndicators } from '../src/planning.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const offer = (ctx, id) => saveOffer(ctx.db, offerBase({ sourceId: id, title: `Poste ${id}`, company: `Société ${id}` })).id;

test('semaines : lundi, semaine ISO, bornes de bilan', () => {
  assert.equal(mondayOf('2026-10-29'), '2026-10-26');
  assert.equal(mondayOf('2026-11-01'), '2026-10-26', 'le dimanche appartient à la semaine du lundi précédent');
  assert.equal(isoWeek('2026-10-29'), '2026-W44');
  assert.equal(isoWeek('2025-12-29'), '2026-W01');
  assert.deepEqual(reviewBounds('week', '2026-W44'), { from: '2026-10-26', to: '2026-11-02', label: '2026-W44', prev: '2026-W43', next: '2026-W45' });
  assert.equal(reviewBounds('month', '2026-12').to, '2027-01-01');
  assert.throws(() => reviewBounds('week', 'n’importe quoi'), OrganisationError);
});

test('planning : jours ouvrés, rendez-vous des candidatures, déplacement d’un jour à l’autre', async () => {
  const ctx = await seededCtx({});
  const job = offer(ctx, 'p1');
  A.recordExternalApplication(ctx, job, { at: '2026-10-20T10:00:00.000Z' });
  A.recordTracking(ctx, job, { kind: 'entretien', at: '2026-10-29T14:00', place: 'Visio' });
  const t1 = addTask(ctx.db, { title: 'Relire le CV', dueOn: '2026-10-27' });
  addTask(ctx.db, { title: 'Pitch', dueOn: '2026-10-30', priority: 'high' });
  addTask(ctx.db, { title: 'Un dimanche', dueOn: '2026-11-01' });
  addTask(ctx.db, { title: 'Semaine suivante', dueOn: '2026-11-03' });
  setTaskDone(ctx.db, t1);
  const w = planningWeek(ctx.db, '2026-10-29');
  assert.equal(w.week, '2026-W44');
  assert.deepEqual(w.days.map((d) => d.label), ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi']);
  assert.deepEqual(w.days[1].tasks.map((t) => t.title), ['Relire le CV']);
  assert.equal(w.days[3].events.some((e) => e.kind === 'entretien'), true);
  assert.deepEqual(w.weekend.tasks.map((t) => t.title), ['Un dimanche']);
  assert.deepEqual(w.progress, { total: 3, done: 1, pct: 33 });
  moveTask(ctx.db, t1, '2026-10-28');
  assert.equal(getTask(ctx.db, t1).due_on, '2026-10-28');
  assert.equal(getTask(ctx.db, t1).title, 'Relire le CV', 'seul le jour change');
  assert.ok(getTask(ctx.db, t1).done_at, 'l’état coché est conservé');
  assert.throws(() => moveTask(ctx.db, t1, 'demain'), OrganisationError);
  assert.throws(() => moveTask(ctx.db, 99999, '2026-10-28'), OrganisationError);
  saveWeekPlan(ctx.db, '2026-W44', { goals: '10 par jour', priorities: 'Entretien jeudi' });
  assert.equal(planningWeek(ctx.db, '2026-10-26').goals, '10 par jour');
  assert.equal(planningWeek(ctx.db, '2026-11-03').goals, '', 'autre semaine : vide');
});

test('bilans : chiffres préremplis depuis le journal, champs libres conservés', async () => {
  const ctx = await seededCtx({});
  const a = offer(ctx, 'b1'); const b = offer(ctx, 'b2');
  A.recordExternalApplication(ctx, a, { at: '2026-10-27T09:00:00.000Z' });
  A.recordExternalApplication(ctx, b, { at: '2026-09-02T09:00:00.000Z' });
  A.recordTracking(ctx, a, { kind: 'entretien', at: '2026-11-20T10:00' });
  const ind = reviewIndicators(ctx.db, 'week', '2026-W44');
  assert.equal(ind.sent, 1);
  assert.equal(reviewIndicators(ctx.db, 'month', '2026-09').sent, 1);
  assert.equal(reviewIndicators(ctx.db, 'month', '2026-08').sent, 0);
  assert.equal(getReview(ctx.db, 'week', '2026-W44').saved, false);
  saveReview(ctx.db, 'week', '2026-W44', { went_well: 'Relances', mood: '7', network_contacts: '3' });
  const r = getReview(ctx.db, 'week', '2026-W44');
  assert.deepEqual([r.saved, r.went_well, r.mood, r.network_contacts], [true, 'Relances', 7, 3]);
  assert.throws(() => saveReview(ctx.db, 'week', '2026-W44', { mood: '11' }), OrganisationError);
  assert.throws(() => saveReview(ctx.db, 'week', '2026-W44', { network_contacts: '-1' }), OrganisationError);
  saveReview(ctx.db, 'month', '2026-10', { notes: 'ok' });
  assert.equal(getReview(ctx.db, 'month', '2026-10').notes, 'ok');
  assert.equal(getReview(ctx.db, 'week', '2026-W44').notes, '', 'semaine et mois sont indépendants');
});

test('pages : onglets, déplacement JSON et repli formulaire, notes, bilan, CSRF', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}, { csrf = true, json = false } = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(json ? { 'x-requested-with': 'app' } : {}) }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  try {
    const id = addTask(ctx.db, { title: 'Tâche du lundi', dueOn: '2026-10-26' });
    const page = await get('/organisation?onglet=planning&date=2026-10-28');
    for (const t of ['Organisation', 'La semaine', 'Tâche du lundi', 'Vendredi']) assert.match(page, new RegExp(t));
    assert.match(page, /src="\/static\/app\.js"/);
    assert.equal((await post('/organisation/deplacer', { task: id, to: '2026-10-28' }, { csrf: false })).status, 403);
    const ok = await post('/organisation/deplacer', { task: id, to: '2026-10-28' }, { json: true });
    assert.deepEqual([ok.status, (await ok.json()).ok], [200, true]);
    assert.equal(getTask(ctx.db, id).due_on, '2026-10-28');
    const bad = await post('/organisation/deplacer', { task: id, to: 'xx' }, { json: true });
    assert.equal(bad.status, 400);
    const form = await post('/organisation/deplacer', { task: id, to: '2026-10-30', back: '/organisation?onglet=planning' });
    assert.equal(form.status, 302);
    assert.equal(getTask(ctx.db, id).due_on, '2026-10-30');
    await post('/organisation/semaine', { week: '2026-W44', goals: 'Objectif', priorities: 'Priorité' });
    assert.match(await get('/organisation?onglet=planning&date=2026-10-28'), /Objectif/);
    // listes générales semées (carnet) et modifiables
    const listes = await get('/organisation?onglet=listes');
    assert.match(listes, /CV et profil/);
    assert.match(listes, /Relances et suivi/);
    // une note s'ajoute depuis la saisie rapide du pense-bête
    await post('/organisation/ajout-rapide', { text: 'Carnet : code du portail', type: 'note' });
    assert.match(await get('/organisation'), /<article class="postit[^"]*">[\s\S]*Carnet : code du portail/);
    // notes
    await post('/organisation/notes/ajouter', { title: 'Piste Acme', body: 'Appeler Marie', kind: 'piste', company: 'Acme' });
    const notes = await get('/organisation?onglet=notes');
    assert.match(notes, /Piste Acme/);
    assert.match(await get('/organisation?onglet=notes&type=idee'), /Aucune note/);
    assert.match(await get('/organisation?onglet=notes&q=marie'), /Piste Acme/);
    // bilan
    await post('/organisation/bilan', { kind: 'week', period: '2026-W44', went_well: 'Bien', mood: '8' });
    assert.match(await get('/organisation?onglet=bilans&type=week&periode=2026-W44'), /Bien/);
    assert.match(await get('/organisation?onglet=bilans&type=month&periode=nimporte'), /<h2>\S+ 20\d\d<\/h2>/, 'période inconnue : période en cours');
    assert.equal((await fetch(`${srv.url}/organisation?onglet=zzz`)).status, 200);
  } finally { srv.server.close(); }
});
