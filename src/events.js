/**
 * JOURNAL DES ÉTAPES d'une candidature (table app_events) : une ligne par changement de statut, appel, entretien, relance ou réponse.
 * Source fiable pour la chronologie et les bilans : le journal général (action_log) ne porte pas d'identifiant de candidature.
 */
const stamp = () => new Date().toISOString();

export const EVENT_KINDS = { created: 'Dossier créé', status: 'Changement de statut', correction: 'Statut corrigé', suggestion: 'Suggestion de statut', brouillon: 'Réponse préparée', appel: 'Appel', entretien: 'Entretien', relance: 'Relance', reponse: 'Réponse', tache_auto: 'Tâche automatique' };

export function logEvent(db, applicationId, kind, { from = null, to = null, detail = null, at = stamp() } = {}) {
  if (!applicationId) return null;
  return db.prepare('INSERT INTO app_events (application_id, at, kind, from_status, to_status, detail) VALUES (?,?,?,?,?,?)')
    .run(applicationId, at, kind, from, to, detail === null ? null : String(detail)).lastInsertRowid;
}

export const eventsOf = (db, applicationId) => db.prepare('SELECT * FROM app_events WHERE application_id = ? ORDER BY at, id').all(applicationId);

/** Rattrape UNE fois les candidatures existantes à partir de leurs dates (aucune ligne n'est réécrite ensuite). */
export function backfillEvents(db) {
  if (db.prepare("SELECT 1 FROM state WHERE key = 'app_events_backfilled'").get()) return 0;
  const rows = db.prepare('SELECT id, status, created_at, applied_at, response_at, call_at, interview_at, interview_place, relance_at, updated_at FROM applications').all();
  const ins = db.prepare('INSERT INTO app_events (application_id, at, kind, from_status, to_status, detail) VALUES (?,?,?,?,?,?)');
  let n = 0;
  db.transaction(() => {
    for (const a of rows) {
      const add = (at, kind, to = null, detail = null) => { if (at) { ins.run(a.id, at, kind, null, to, detail); n++; } };
      add(a.created_at, 'created', 'DISCOVERED');
      add(a.applied_at, 'status', 'APPLIED');
      add(a.call_at, 'appel');
      add(a.interview_at, 'entretien', null, a.interview_place);
      add(a.relance_at, 'relance');
      add(a.response_at, 'reponse');
      if (['INTERVIEW', 'OFFER', 'REJECTED'].includes(a.status)) add(a.response_at ?? a.updated_at, 'status', a.status);
    }
    db.prepare("INSERT INTO state (key, value) VALUES ('app_events_backfilled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(stamp());
  })();
  return n;
}
