import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { approve, markApplied, setStatus, WorkflowError } from '../src/applications.js';

/** Candidature approuvée avec CV et lettre (données fictives). */
function approvedOffer(ctx, n) {
  const id = saveOffer(ctx.db, offerBase({ title: `Poste fictif ${n}`, company: `Entreprise fictive ${n}`, sourceId: `st${n}`, url: `https://t.example/st${n}` })).id;
  const cv = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id LIMIT 1').get();
  ctx.db.prepare("UPDATE applications SET status = 'READY', cv_resume_id = ?, cv_used = ?, cover_letter = 'Lettre fictive.' WHERE job_id = ?").run(cv.id, cv.label, id);
  approve({ ...ctx, requireLetter: false }, id);
  return id;
}
const row = (ctx, id) => ctx.db.prepare('SELECT status, submitted_via, applied_at FROM applications WHERE job_id = ?').get(id);

test('marquage manuel : « envoyée » mais non vérifiée (submitted_via = declared), jamais présentée comme un envoi confirmé', async () => {
  const ctx = withLetterModel(await seededCtx({}));
  const id = approvedOffer(ctx, 1);
  markApplied(ctx, id);
  assert.deepEqual([row(ctx, id).status, row(ctx, id).submitted_via], ['APPLIED', 'declared']);
});

test('brouillon ou préparation : aucune trace d’envoi (statut et mode restent vides)', async () => {
  const ctx = withLetterModel(await seededCtx({}));
  const id = approvedOffer(ctx, 2);
  assert.equal(row(ctx, id).status, 'APPROVED');
  assert.equal(row(ctx, id).submitted_via, null, 'approuvée ≠ envoyée');
  assert.equal(row(ctx, id).applied_at, null);
});

test('transition interdite : une candidature non approuvée ne passe pas à « envoyée »', async () => {
  const ctx = withLetterModel(await seededCtx({}));
  const id = saveOffer(ctx.db, offerBase({ title: 'Poste non préparé', company: 'Entreprise non préparée', sourceId: 'st3', url: 'https://t.example/st3' })).id;
  assert.throws(() => setStatus(ctx, id, 'APPLIED'), WorkflowError);
  assert.equal(row(ctx, id).status, 'DISCOVERED');
  assert.equal(row(ctx, id).submitted_via, null);
});

test('erreur pendant le marquage : statut inchangé, aucun envoi enregistré', async () => {
  const ctx = withLetterModel(await seededCtx({}));
  const id = approvedOffer(ctx, 4);
  const broken = { ...ctx, logger: { log() { throw new Error('journal indisponible'); } } };
  assert.throws(() => markApplied(broken, id), /journal indisponible/);
  assert.equal(row(ctx, id).status, 'APPROVED', 'pas d’avancement artificiel');
  assert.equal(row(ctx, id).submitted_via, null);
});
