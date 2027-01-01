import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { calendarEvents, countByKind, listApplications, filterApplications, timeline, periodRange } from '../src/suivi-data.js';
import { columnOf, moveCard, boardData, COLUMNS, toRelance } from '../src/kanban.js';
import { addTask, setTaskDone, updateTask, deleteTask, OrganisationError } from '../src/organisation.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-14T10:00:00Z') }); // dates fixes : la règle des trois semaines dépend du jour

const offer = (ctx, id, o = {}) => saveOffer(ctx.db, offerBase({ sourceId: id, title: `Poste ${id}`, company: `Société ${id}`, ...o })).id;
const status = (ctx, id) => A.getApplicationByJob(ctx.db, id).status;

test('périodes : mois, semaine (lundi) et jour', () => {
  assert.deepEqual(periodRange('mois', '2026-10-29'), { from: '2026-10-01', to: '2026-11-01', prev: '2026-09-01', next: '2026-11-01' });
  assert.equal(periodRange('semaine', '2026-10-29').from, '2026-10-26');
  assert.equal(periodRange('semaine', '2026-10-29').to, '2026-11-02');
  assert.deepEqual(periodRange('jour', '2026-10-29'), { from: '2026-10-29', to: '2026-10-30', prev: '2026-10-28', next: '2026-10-30' });
});

test('calendrier : candidatures et tâches, filtre par type, jamais hors période', async () => {
  const ctx = await seededCtx({});
  const a = offer(ctx, 'a');
  const b = offer(ctx, 'b');
  A.recordExternalApplication(ctx, a, { at: '2026-10-05T10:00:00.000Z' });
  knownContact(ctx, a);
  A.recordTracking(ctx, a, { kind: 'entretien', at: '2026-10-20T14:30', place: 'Visio' });
  A.recordExternalApplication(ctx, b, { at: '2026-09-28T10:00:00.000Z' });
  knownContact(ctx, b);
  const appA = A.getApplicationByJob(ctx.db, a).id;
  addTask(ctx.db, { title: 'Relire la lettre', dueOn: '2026-10-20', applicationId: appA });
  addTask(ctx.db, { title: 'Hors période', dueOn: '2026-12-01' });
  const ev = calendarEvents(ctx.db, { from: '2026-10-01', to: '2026-11-01' });
  assert.deepEqual(countByKind(ev), { envoi: 1, reponse: 0, appel: 0, entretien: 1, preparation: 1, relance: 0, conseil: 1, tache: 1 });
  const itw = ev.find((e) => e.kind === 'entretien');
  assert.equal(itw.date, '2026-10-20');
  assert.equal(itw.time, '14:30');
  assert.equal(itw.place, 'Visio');
  assert.equal(ev.findIndex((e) => e.kind === 'entretien') < ev.findIndex((e) => e.kind === 'tache'), true, 'à date égale : l’entretien avant la tâche');
  assert.deepEqual(calendarEvents(ctx.db, { from: '2026-10-01', to: '2026-11-01', types: ['tache'] }).map((e) => e.kind), ['tache']);
  assert.equal(calendarEvents(ctx.db, { from: '2026-10-20', to: '2026-10-21' }).length, 2);
});

test('liste : recherche, filtres et tri', async () => {
  const ctx = await seededCtx({});
  const ids = ['a', 'b', 'c'].map((k) => offer(ctx, k));
  A.recordExternalApplication(ctx, ids[0], { at: '2026-10-01T10:00:00.000Z' });
  knownContact(ctx, ids[0]);
  A.recordExternalApplication(ctx, ids[1], { at: '2026-10-10T10:00:00.000Z' });
  A.recordTracking(ctx, ids[1], { kind: 'entretien', at: '2099-01-10T10:00' });
  A.setStatus(ctx, ids[2], 'REVIEW');
  const rows = listApplications(ctx.db, new Date('2026-10-20T00:00:00Z'));
  assert.equal(rows.length, 3);
  assert.deepEqual(filterApplications(rows, { statut: 'APPLIED' }).map((r) => r.company), ['Société a']);
  assert.deepEqual(filterApplications(rows, { q: 'société b' }).map((r) => r.company), ['Société b']);
  assert.deepEqual(filterApplications(rows, { entretien: 'prevu' }, new Date('2026-10-20T00:00:00Z')).map((r) => r.company), ['Société b']);
  assert.deepEqual(filterApplications(rows, { sansReponse: true }).map((r) => r.company).sort(), ['Société a']);
  assert.deepEqual(filterApplications(rows, { relance: 'retard' }, new Date('2026-10-20T00:00:00Z')).map((r) => r.company), ['Société a']);
  assert.deepEqual(filterApplications(rows, { envoiDe: '2026-10-05', envoiA: '2026-10-31' }).map((r) => r.company), ['Société b']);
});

test('chronologie : étapes, instantané approuvé, lettre ; sans doublon ; filtrable par candidature', async () => {
  const ctx = await seededCtx({});
  const a = offer(ctx, 'a');
  const b = offer(ctx, 'b');
  A.setStatus(ctx, a, 'REVIEW');
  A.recordExternalApplication(ctx, a, { at: '2026-10-05T10:00:00.000Z' });
  A.recordTracking(ctx, a, { kind: 'relance', at: '2026-10-12' });
  const appA = A.getApplicationByJob(ctx.db, a).id;
  const mine = timeline(ctx.db, { applicationId: appA });
  assert.deepEqual(mine.map((e) => e.label).sort(), ['Dossier créé', 'Relance', 'Statut : Envoyée', 'Statut : À préparer'].sort());
  assert.ok(mine.every((e, i) => i === 0 || String(mine[i - 1].at) >= String(e.at)), 'plus récent d’abord');
  assert.ok(mine.every((e) => e.jobId === a));
  assert.equal(mine.filter((e) => e.label === 'Statut : Envoyée').length, 1, 'l’instantané « envoyé » ne double pas l’étape');
  assert.ok(timeline(ctx.db).some((e) => e.jobId === b), 'vue globale : toutes les candidatures');
});

test('tâches : validation, cocher, modifier, supprimer', async () => {
  const ctx = await seededCtx({});
  assert.throws(() => addTask(ctx.db, { title: '  ' }), OrganisationError);
  assert.throws(() => addTask(ctx.db, { title: 'x', dueOn: '30/10/2026' }), /Date invalide/);
  assert.throws(() => addTask(ctx.db, { title: 'x', applicationId: 999 }), /introuvable/);
  const id = addTask(ctx.db, { title: 'Appeler le RH', dueOn: '2026-10-30', priority: 'high' });
  setTaskDone(ctx.db, id);
  assert.ok(ctx.db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(id).done_at);
  setTaskDone(ctx.db, id, false);
  assert.equal(ctx.db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(id).done_at, null);
  updateTask(ctx.db, id, { title: 'Appeler le RH demain', priority: 'low' });
  assert.equal(ctx.db.prepare('SELECT title, priority FROM tasks WHERE id = ?').get(id).priority, 'low');
  deleteTask(ctx.db, id);
  assert.throws(() => setTaskDone(ctx.db, id), /introuvable/);
});

test('kanban : colonnes, cartes limitées aux bonnes offres', async () => {
  const ctx = await seededCtx({});
  const good = offer(ctx, 'good');
  const weak = offer(ctx, 'weak');
  ctx.db.prepare("UPDATE applications SET match_score = ?, kept_at = '2026-10-01' WHERE job_id = ?").run(90, good);
  ctx.db.prepare('UPDATE applications SET match_score = ? WHERE job_id = ?').run(5, weak);
  const board = boardData(ctx.db);
  assert.deepEqual(board.columns.map((c) => c.id), COLUMNS.map((c) => c.id));
  assert.deepEqual(board.columns.find((c) => c.id === 'preparer').cards.map((c) => c.company), ['Société good']);
  assert.equal(columnOf({ status: 'APPLIED' }), 'envoyees');
  assert.equal(toRelance({ status: 'APPLIED', due: '2026-10-01', response_at: null }, '2026-10-20'), true);
  assert.equal(toRelance({ status: 'APPLIED', due: '2026-10-30', response_at: null }, '2026-10-20'), false);
  assert.equal(columnOf({ status: 'REJECTED' }), 'terminees');
  assert.equal(columnOf({ status: 'APPROVED' }), 'relire');
  assert.equal(columnOf({ status: 'REVIEW' }), null, 'simple offre : pas encore une candidature');
});

test('kanban : les déplacements respectent les règles métier (aucun contournement)', async () => {
  const ctx = await seededCtx({});
  ctx.requireLetter = false;
  const j = offer(ctx, 'k1');
  // offre → preparer : elle est gardée, son statut ne change pas
  assert.equal((await moveCard(ctx, j, 'preparer')).ok, true);
  assert.equal(columnOf(listApplications(ctx.db).find((r) => r.job_id === j)), 'preparer');
  const before = status(ctx, j);
  // preparer → relire : lance la préparation (jamais d'écriture directe)
  const prep = await moveCard(ctx, j, 'relire');
  assert.equal(prep.ok, true);
  assert.equal(prep.prepare, true);
  assert.equal(status(ctx, j), before, 'le service ne change pas le statut : la préparation s’en charge');
  // interdits : sauter directement à « Envoyées », « Entretien », « Offre »
  assert.match((await moveCard(ctx, j, 'envoyees')).message, /préparé puis approuvé|hors de l’outil/);
  assert.match((await moveCard(ctx, j, 'entretien')).message, /candidature envoyée/);
  assert.equal(status(ctx, j), before);
  A.setStatus(ctx, j, 'REVIEW');
  // approuvé → envoyées : confirmation puis markApplied
  A.setStatus(ctx, j, 'READY');
  ctx.db.prepare('UPDATE applications SET cv_resume_id = (SELECT id FROM resumes LIMIT 1), cover_letter = ? WHERE job_id = ?').run('Lettre', j);
  A.approve(ctx, j);
  assert.equal((await moveCard(ctx, j, 'envoyees')).needs, 'confirm');
  assert.equal(status(ctx, j), 'APPROVED');
  assert.equal((await moveCard(ctx, j, 'envoyees', { confirm: true })).ok, true);
  assert.equal(status(ctx, j), 'APPLIED');
  // envoyées : pas de retour en arrière
  assert.equal((await moveCard(ctx, j, 'preparer')).ok, false);
  assert.equal((await moveCard(ctx, j, 'offres')).ok, false);
  // entretien : demande une date
  assert.equal((await moveCard(ctx, j, 'entretien')).needs, 'date');
  assert.equal((await moveCard(ctx, j, 'entretien', { at: '2026-11-03T14:30', place: 'Visio' })).ok, true);
  assert.equal(status(ctx, j), 'INTERVIEW');
  // refus : confirmation, puis plus aucun rappel
  assert.equal((await moveCard(ctx, j, 'terminees')).needs, 'confirm');
  assert.equal(status(ctx, j), 'INTERVIEW');
  assert.equal((await moveCard(ctx, j, 'terminees', { confirm: true })).ok, true);
  assert.equal(status(ctx, j), 'REJECTED');
  assert.equal((await moveCard(ctx, j, 'entretien', { at: '2026-11-04T10:00' })).ok, false, 'une candidature refusée ne rouvre pas');
});

test('kanban : archiver une offre non envoyée, la rouvrir, la retirer ; relance signalée dans « Envoyées »', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'k2');
  assert.equal((await moveCard(ctx, j, 'terminees')).needs, 'confirm');
  assert.equal((await moveCard(ctx, j, 'terminees', { confirm: true })).ok, true);
  assert.equal(status(ctx, j), 'CLOSED');
  assert.equal((await moveCard(ctx, j, 'preparer')).ok, true);
  assert.equal(status(ctx, j), 'REVIEW');
  const k = offer(ctx, 'k3');
  A.recordExternalApplication(ctx, k, { at: '2026-10-01T10:00:00.000Z' });
  knownContact(ctx, k);
  assert.equal((await moveCard(ctx, j, 'offres')).ok, true, 'retirée de la liste');
  assert.equal(columnOf(listApplications(ctx.db).find((r) => r.job_id === j)), null);
  const card = () => boardData(ctx.db).columns.find((c) => c.id === 'envoyees').cards.find((r) => r.job_id === k);
  assert.equal(card().relance, true);
  A.recordTracking(ctx, k, { kind: 'relance', at: new Date().toISOString().slice(0, 10) });
  assert.equal(card().relance, false, 'relance notée : plus rien à faire aujourd’hui');
  assert.equal(status(ctx, k), 'APPLIED');
  assert.equal((await moveCard(ctx, 99999, 'preparer')).ok, false);
  assert.equal((await moveCard(ctx, k, 'nimporte')).ok, false);
});
