import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact, locationOf } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { parseQuick, quickAdd, syncAutoTasks } from '../src/org-auto.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

test('ajout rapide : la date est reconnue dans la phrase ; détails facultatifs', () => {
  const t = '2026-12-16'; // mercredi
  assert.deepEqual(parseQuick('Relancer Acme vendredi', t), { title: 'Relancer Acme', dueOn: '2026-12-18' });
  assert.equal(parseQuick('Appeler le RH demain', t).dueOn, '2026-12-17');
  assert.equal(parseQuick('envoyer le portfolio 12/01', t).dueOn, '2027-01-12');
  assert.equal(parseQuick('point dans 3 jours', t).dueOn, '2026-12-19');
  assert.deepEqual(parseQuick('Juste une idée', t), { title: 'Juste une idée', dueOn: null });
});

test('tableau : ajout en une ligne, lien et note facultatifs, candidatures envoyées/entretien ajoutées toutes seules, tâches auto fermées à la clôture', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'o1', company: 'Acme', url: 'https://t.example/o1' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run('2026-12-01T10:00:00Z', id);
  assert.equal(syncAutoTasks(ctx.db, '2026-12-16').created, 0, 'aucune coordonnée visible : aucune relance demandée');
  knownContact(ctx, id);
  const r = syncAutoTasks(ctx.db, '2026-12-16');
  assert.equal(r.created, 1);
  assert.equal(syncAutoTasks(ctx.db, '2026-12-16').created, 0, 'idempotent');
  const t = ctx.db.prepare("SELECT title, due_on FROM tasks WHERE description LIKE 'auto:relance%'").get();
  assert.deepEqual({ ...t }, { title: 'Relancer Acme', due_on: '2026-12-16' });
  ctx.db.prepare("UPDATE applications SET status = 'INTERVIEW' WHERE job_id = ?").run(id); // réponse détectée dans un mail
  assert.equal(syncAutoTasks(ctx.db, '2026-12-16').created, 1);
  assert.ok(ctx.db.prepare("SELECT 1 FROM tasks WHERE title LIKE 'Préparer l’entretien%'").get());
  ctx.db.prepare("UPDATE applications SET status = 'REJECTED' WHERE job_id = ?").run(id);
  assert.ok(syncAutoTasks(ctx.db, '2026-12-16').closed >= 1);
  assert.throws(() => quickAdd(ctx.db, { text: 'x', link: 'javascript:alert(1)' }), /http/);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const post = (p, f) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...f }) });
    const res = await post('/organisation/ajout-rapide', { text: 'Appeler le RH demain', link: 'https://exemple.test/x', note: 'demander le salaire' });
    assert.match(decodeURIComponent(locationOf(res)), /Ajouté : Appeler le RH/);
    const page = await (await fetch(`${srv.url}/organisation`)).text();
    assert.match(page, /name="text"/);
    assert.match(page, /class="quick-more"/); // tout est affiché, rien à déplier
    assert.doesNotMatch(page, /<summary>Date/);
    assert.doesNotMatch(page, /id="kanban"/, 'un seul tableau des candidatures : dans Candidatures');
    assert.match(page, /Appeler le RH/);
    assert.match(page, /href="https:\/\/exemple\.test\/x"/);
    assert.doesNotMatch(page, /<nav class="utabs"/, 'une seule page, sans onglets');
    assert.match(page, /<div class="memo-board">/);
  } finally { srv.server.close(); }
});
