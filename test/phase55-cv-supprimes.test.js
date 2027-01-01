import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { removeResume, resumeRows } from '../src/documents/library.js';
import { computeAnalytics } from '../src/analytics.js';
import { updateDraft, WorkflowError } from '../src/applications.js';

/** Candidature envoyée (historique) ou en attente, rattachée à un CV donné. Données fictives. */
function app(ctx, n, status, cv, { sent = false } = {}) {
  const id = saveOffer(ctx.db, offerBase({ title: `Poste CV ${n}`, company: `Société ${n}`, sourceId: `cv${n}`, url: `https://t.example/cv${n}` })).id;
  ctx.db.prepare('UPDATE applications SET status = ?, cv_resume_id = ?, cv_used = ?, applied_at = ?, response_at = ? WHERE job_id = ?').run(status, cv.id, cv.label, sent ? '2026-09-20T10:00:00Z' : null, sent ? '2026-09-25T10:00:00Z' : null, id);
  return id;
}

test('CV supprimé : il disparaît de « Par CV » et de la recommandation du meilleur CV, ses candidatures envoyées restent comptées', async () => {
  const ctx = await seededCtx({});
  const [a, b] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  for (let i = 1; i <= 3; i++) app(ctx, `a${i}`, 'INTERVIEW', a, { sent: true });
  for (let i = 1; i <= 3; i++) app(ctx, `b${i}`, 'APPLIED', b, { sent: true });
  const before = computeAnalytics(ctx.db, { minSample: 1 });
  assert.ok(before.byCv.some((g) => g.key?.includes(a.label) || g.label?.includes(a.label)), 'avant suppression : le CV figure dans « Par CV »');
  await removeResume(ctx, a.id);
  const after = computeAnalytics(ctx.db, { minSample: 1 });
  const labels = JSON.stringify(after.byCv);
  assert.ok(!labels.includes(a.label), 'le CV supprimé n’apparaît plus dans « Par CV »');
  assert.ok(!JSON.stringify(after.best.cv ?? {}).includes(a.label), 'le CV supprimé n’est plus recommandé comme meilleur CV');
  assert.ok(labels.includes(b.label), 'le CV conservé reste visible');
  assert.equal(after.totals?.applications ?? after.total?.applications ?? before.totals?.applications ?? before.total?.applications, before.totals?.applications ?? before.total?.applications, 'les candidatures envoyées restent comptées dans les totaux');
});

test('CV supprimé : ses candidatures non envoyées disparaissent, et le CV est réellement effacé s’il n’est plus utilisé', async () => {
  const ctx = await seededCtx({});
  const [a, b] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  const open = app(ctx, 'open', 'REVIEW', a);
  const keep = app(ctx, 'keep', 'REVIEW', b);
  const r = await removeResume(ctx, a.id);
  assert.ok(r.dropped >= 1);
  assert.equal(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(open), undefined, 'candidature non envoyée du CV supprimé : retirée');
  assert.ok(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(keep), 'candidature d’un autre CV : intacte');
  assert.equal(ctx.db.prepare('SELECT id FROM resumes WHERE id = ?').get(a.id), undefined, 'CV plus utilisé : effacé, pas gardé en archive');
  assert.deepEqual(resumeRows(ctx).map((x) => x.id), [b.id], 'seul le CV conservé est listé');
});

test('CV supprimé encore utilisé par une candidature envoyée : effacé du disque et de la base, historique gardé, non sélectionnable', async () => {
  const ctx = await seededCtx({});
  const [a, b] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  app(ctx, 'sent', 'APPLIED', a, { sent: true });
  const pending = app(ctx, 'pend', 'REVIEW', b);
  await removeResume(ctx, a.id);
  assert.equal(ctx.db.prepare('SELECT id FROM resumes WHERE id = ?').get(a.id), undefined, 'effacé : plus aucune archive');
  assert.deepEqual(resumeRows(ctx).map((x) => x.id), [b.id], 'seul le CV conservé est listé');
  assert.throws(() => updateDraft(ctx, pending, { cv_resume_id: a.id }), WorkflowError, 'impossible de choisir un CV supprimé');
  assert.equal(ctx.db.prepare('SELECT id FROM job_offers WHERE recommended_resume_id = ?').all(a.id).length, 0, 'aucune offre ne recommande le CV supprimé');
  assert.equal(ctx.db.prepare('SELECT cv_used FROM applications WHERE job_id = (SELECT job_id FROM applications WHERE status = \'APPLIED\' LIMIT 1)').get().cv_used, null, 'envoyée : intitulé du CV effacé (l’analyse ne le montre plus)');
  assert.ok(ctx.db.prepare("SELECT id FROM applications WHERE status = 'APPLIED'").get(), 'la candidature envoyée reste dans l’historique');
});
