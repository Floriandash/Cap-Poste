/** Tables qui possèdent la colonne `col` (lues dans le schéma : aucune liste à maintenir à la main quand une table s'ajoute). */
const known = new WeakMap(); // relu seulement si le schéma change : des milliers d'offres peuvent être retirées d'un coup
function tablesWith(db, col, except) {
  const version = db.pragma('schema_version', { simple: true });
  if (known.get(db)?.version !== version) known.set(db, { version });
  return known.get(db)[col] ??= db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> ?").all(except)
    .map((t) => t.name).filter((n) => db.prepare(`PRAGMA table_info(${n})`).all().some((c) => c.name === col));
}

/** Retire tout ce qui pointe vers une candidature, avant de la supprimer : tâches d'abord (elles pointent aussi vers les listes). */
export function deleteAppDependents(db, appId) {
  db.prepare('DELETE FROM tasks WHERE application_id = ? OR checklist_id IN (SELECT id FROM checklists WHERE application_id = ?)').run(appId, appId);
  for (const t of tablesWith(db, 'application_id', 'applications')) db.prepare(`DELETE FROM ${t} WHERE application_id = ?`).run(appId);
}

/** Supprime une offre et ce qui pointe vers elle (vérification en ligne, analyse). @returns {number} 1 si elle existait */
export function deleteOffer(db, jobId) {
  for (const t of tablesWith(db, 'job_id', 'job_offers')) if (t !== 'applications') db.prepare(`DELETE FROM ${t} WHERE job_id = ?`).run(jobId);
  return db.prepare('DELETE FROM job_offers WHERE id = ?').run(jobId).changes;
}

/** Vrai si l'utilisateur a saisi du contenu rattaché à cette candidature (tâche, note, liste, préparation d'entretien). */
export const HAS_USER_CONTENT = `
  OR EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id)
  OR EXISTS (SELECT 1 FROM checklists k WHERE k.application_id = a.id)
  OR EXISTS (SELECT 1 FROM notes n WHERE n.application_id = a.id)
  OR EXISTS (SELECT 1 FROM interview_notes q WHERE q.application_id = a.id)`;
