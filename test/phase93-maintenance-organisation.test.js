import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { exportBackup, importBackup } from '../src/maintenance/backup.js';
import { eraseAllPersonalData } from '../src/maintenance/erase.js';
import { deleteAppDependents } from '../src/maintenance/app-children.js';
import { getApplicationByJob, recordExternalApplication } from '../src/applications.js';

const n = (db, t, where = '1 = 1') => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE ${where}`).get().c;

async function withOrganisation() {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ sourceId: 'org1' }));
  const app = getApplicationByJob(ctx.db, r.id);
  recordExternalApplication(ctx, r.id, { at: '2026-10-05T10:00:00.000Z' });
  const t = '2026-10-29T08:00:00.000Z';
  const list = ctx.db.prepare("INSERT INTO checklists (application_id, title, created_at) VALUES (?, 'Nouvelle candidature', ?)").run(app.id, t).lastInsertRowid;
  ctx.db.prepare("INSERT INTO tasks (checklist_id, application_id, title, due_on, created_at) VALUES (?, ?, 'Lire l’annonce', '2026-10-30', ?)").run(list, app.id, t);
  ctx.db.prepare("INSERT INTO notes (title, body, application_id, created_at, updated_at) VALUES ('Contact', 'Mme Dupont', ?, ?, ?)").run(app.id, t, t);
  ctx.db.prepare("INSERT INTO interview_notes (application_id, pitch, updated_at) VALUES (?, 'Mon pitch', ?)").run(app.id, t);
  // éléments généraux (hors candidature)
  const gen = ctx.db.prepare("INSERT INTO checklists (application_id, title, category, created_at) VALUES (NULL, 'CV et profil', 'cv', ?)").run(t).lastInsertRowid;
  ctx.db.prepare("INSERT INTO tasks (checklist_id, title, created_at) VALUES (?, 'Mettre à jour le CV', ?)").run(gen, t);
  ctx.db.prepare("INSERT INTO notes (title, body, created_at, updated_at) VALUES ('Piste', 'Agence X', ?, ?)").run(t, t);
  ctx.db.prepare("INSERT INTO reviews (kind, period, went_well, updated_at) VALUES ('week', '2026-W44', 'Beaucoup de relances', ?)").run(t);
  return { ctx, app, jobId: r.id };
}

test('suppression d’une candidature : ses listes, tâches, notes et préparation partent avec elle', async () => {
  const { ctx, app } = await withOrganisation();
  deleteAppDependents(ctx.db, app.id);
  ctx.db.prepare('DELETE FROM application_snapshots WHERE application_id = ?').run(app.id);
  ctx.db.prepare('DELETE FROM applications WHERE id = ?').run(app.id);
  assert.equal(n(ctx.db, 'tasks', 'application_id IS NOT NULL'), 0);
  assert.equal(n(ctx.db, 'checklists', 'application_id IS NOT NULL'), 0);
  assert.equal(n(ctx.db, 'notes', 'application_id IS NOT NULL'), 0);
  assert.equal(n(ctx.db, 'interview_notes'), 0);
  assert.equal(n(ctx.db, 'checklists', 'application_id IS NULL'), 1, 'les listes générales restent');
});

test('effacement complet : tout le contenu personnel d’organisation est supprimé', async () => {
  const { ctx } = await withOrganisation();
  eraseAllPersonalData(ctx.db, ctx.config);
  for (const t of ['tasks', 'checklists', 'notes', 'reviews', 'interview_notes', 'app_events']) assert.equal(n(ctx.db, t), 0, t);
});

test('sauvegarde puis restauration : listes, tâches, notes, bilans et préparation retrouvés, sans doublon', async () => {
  const { ctx } = await withOrganisation();
  const zip = exportBackup(ctx.db, ctx.config);
  eraseAllPersonalData(ctx.db, ctx.config);
  const counts = importBackup(ctx.db, ctx.config, zip);
  assert.ok(counts.organisation >= 5);
  assert.equal(n(ctx.db, 'checklists'), 2);
  assert.equal(n(ctx.db, 'tasks'), 2);
  assert.equal(n(ctx.db, 'notes'), 2);
  assert.equal(n(ctx.db, 'reviews'), 1);
  assert.equal(n(ctx.db, 'interview_notes'), 1);
  const task = ctx.db.prepare("SELECT t.title, k.title AS list, a.company FROM tasks t JOIN checklists k ON k.id = t.checklist_id JOIN applications a ON a.id = t.application_id").get();
  assert.equal(task.title, 'Lire l’annonce');
  assert.equal(task.list, 'Nouvelle candidature');
  // restaurer une seconde fois ne duplique ni les éléments généraux ni ceux des candidatures déjà présentes
  importBackup(ctx.db, ctx.config, zip);
  assert.equal(n(ctx.db, 'checklists'), 2);
  assert.equal(n(ctx.db, 'tasks'), 2);
  assert.equal(n(ctx.db, 'notes'), 2);
  assert.equal(n(ctx.db, 'reviews'), 1);
});
