import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { addTask, addNote, addContact } from '../src/organisation.js';
import { globalSearch } from '../src/global-search.js';
import { computeNotifications, notificationsView, actOnNotifications } from '../src/notifications.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const offer = (ctx, id, o = {}) => saveOffer(ctx.db, offerBase({ sourceId: id, title: `Poste ${id}`, company: `Société ${id}`, ...o })).id;

test('recherche globale : offres, candidatures, notes, contacts, tâches ; jokers neutralisés', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'g1', { company: 'Zébulon SA', title: 'Chargé de mission' });
  A.recordExternalApplication(ctx, j, { at: '2026-10-01T10:00:00.000Z' });
  const appId = A.getApplicationByJob(ctx.db, j).id;
  addNote(ctx.db, { title: 'Piste zébulon', body: 'Appeler la RH', applicationId: appId });
  addContact(ctx.db, appId, { name: 'Marie Zébulon', email: 'marie@zebulon.example' });
  addTask(ctx.db, { title: 'Relire lettre Zébulon', dueOn: '2026-10-05', applicationId: appId });
  const r = globalSearch(ctx.db, 'zébulon');
  assert.deepEqual([r.offers.length, r.applications.length, r.notes.length, r.contacts.length, r.tasks.length], [1, 1, 1, 1, 1]);
  assert.equal(globalSearch(ctx.db, 'z').total, 0, 'une lettre ne suffit pas');
  assert.equal(globalSearch(ctx.db, '%%').total, 0, 'les jokers ne ratissent pas tout');
  assert.equal(globalSearch(ctx.db, "'; DROP TABLE notes;--").total, 0);
});

test('notifications : relances en retard, entretien sous 48 h, tâches échues, réponses ; lu, ignoré, réapparition si la date change', async () => {
  const ctx = await seededCtx({});
  const now = new Date('2026-10-30T10:00:00Z');
  const late = offer(ctx, 'n1'); A.recordExternalApplication(ctx, late, { at: '2026-10-12T10:00:00.000Z' }); knownContact(ctx, late);
  const itw = offer(ctx, 'n2'); A.recordExternalApplication(ctx, itw, { at: '2026-10-25T10:00:00.000Z' });
  A.recordTracking(ctx, itw, { kind: 'entretien', at: '2026-10-31T09:00' });
  const far = offer(ctx, 'n3'); A.recordExternalApplication(ctx, far, { at: '2026-10-29T10:00:00.000Z' });
  A.recordTracking(ctx, far, { kind: 'entretien', at: '2026-12-31T09:00' });
  addTask(ctx.db, { title: 'En retard', dueOn: '2026-10-28' });
  addTask(ctx.db, { title: 'Demain', dueOn: '2026-10-31' });
  const view = () => notificationsView(ctx.db, now);
  assert.deepEqual(computeNotifications(ctx.db, now).map((n) => n.kind).sort(), ['entretien', 'relance', 'tache'].sort(), 'sans contact connu : pas de relance pour l’autre candidature');
  const relance = view().items.find((n) => n.kind === 'relance');
  assert.equal(view().count, 3);
  actOnNotifications(ctx.db, { keys: [relance.key], action: 'read' }, now);
  assert.equal(view().count, 2, 'lue : reste affichée, ne compte plus');
  assert.equal(view().items.find((n) => n.key === relance.key).read, true);
  actOnNotifications(ctx.db, { keys: [relance.key], action: 'ignore' }, now);
  assert.equal(view().items.some((n) => n.key === relance.key), false, 'ignorée : masquée');
  // la date de la relance change : la notification revient (nouveau rappel)
  ctx.db.prepare('UPDATE applications SET relance_at = ? WHERE job_id = ?').run('2026-10-20', late);
  assert.equal(view().items.some((n) => n.kind === 'relance'), true, 'nouvelle date : réapparaît');
  actOnNotifications(ctx.db, { all: true, action: 'ignore' }, now);
  assert.equal(view().items.length, 0, 'tout ignorer');
  actOnNotifications(ctx.db, { all: true, action: 'restore' }, now);
  assert.ok(view().items.length >= 3, 'réafficher les ignorées');
  const response = offer(ctx, 'n4'); A.recordExternalApplication(ctx, response, { at: '2026-10-01T10:00:00.000Z' });
  ctx.db.prepare("UPDATE applications SET response_at = '2026-10-30T08:00:00.000Z' WHERE job_id = ?").run(response);
  assert.equal(view().items.some((n) => n.kind === 'reponse' && !n.read), true);
  actOnNotifications(ctx.db, { all: true, action: 'read' }, now);
  assert.equal(view().count, 0, 'tout marquer comme lu');
});

test('pages : recherche dans l’en-tête, cloche, notifications, actions rapides', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'w1', { company: 'Acme' });
  A.recordExternalApplication(ctx, j, { at: new Date(Date.now() - 10 * 86400_000).toISOString() });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  try {
    const home = await get('/');
    assert.match(home, /action="\/recherche-globale"/);
    assert.match(home, /href="\/notifications"/);
    assert.match(await get('/recherche-globale?q=acme'), /Acme/);
    assert.match(await get('/recherche-globale?q=a'), /au moins deux lettres/);
    assert.match(await get('/notifications'), /Notifications/);
    assert.equal((await post('/notifications/action', { action: 'read', all: '1' }, false)).status, 403);
    assert.equal((await post('/notifications/action', { action: 'read', all: '1' })).status, 302);
    assert.match(await get('/candidatures?vue=kanban'), /Actions rapides/);
    assert.match(await get('/candidatures?vue=liste'), /Actions rapides/);
    const r = await post(`/suivi/${j}/etape`, { kind: 'relance', back: '/candidatures?vue=liste' });
    assert.equal(r.status, 302);
    assert.equal(A.getApplicationByJob(ctx.db, j).relance_at != null, true);
  } finally { srv.server.close(); }
});
