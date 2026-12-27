import { now } from '../db/index.js';
import { updateDraft } from '../applications.js';

/** Versions de la lettre d'une candidature (une par rédaction : moteur recommandé, ou une autre IA choisie). */
export function addVersion(db, applicationId, { text, engine = null, recommended = false, mode = null, by = null, modelLabel = null, issues = [] }) {
  if (!text?.trim()) return null;
  // 30 versions au plus par candidature (les plus anciennes sont retirées)
  const id = db.prepare('INSERT INTO letter_versions (application_id, created_at, engine, recommended, mode, by, model_label, text, issues) VALUES (?,?,?,?,?,?,?,?,?)').run(applicationId, now(), engine, recommended ? 1 : 0, mode, by, modelLabel, text, JSON.stringify(issues)).lastInsertRowid;
  db.prepare('DELETE FROM letter_versions WHERE application_id = ? AND id NOT IN (SELECT id FROM letter_versions WHERE application_id = ? ORDER BY id DESC LIMIT 30)').run(applicationId, applicationId);
  return Number(id);
}

export function listVersions(db, applicationId) {
  return db.prepare('SELECT * FROM letter_versions WHERE application_id = ? ORDER BY id DESC').all(applicationId).map((v) => ({ ...v, issues: JSON.parse(v.issues || '[]') }));
}

/** Adopte une version : elle devient la lettre de la candidature (révision enregistrée, approbation retirée à relire). */
export function useVersion(ctx, jobId, versionId) {
  const app = ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(jobId);
  const v = app && ctx.db.prepare('SELECT * FROM letter_versions WHERE id = ? AND application_id = ?').get(versionId, app.id);
  if (!v) throw new Error('Version introuvable');
  return updateDraft(ctx, jobId, { cover_letter: v.text });
}
