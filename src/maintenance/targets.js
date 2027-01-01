import { targetIdsOf } from '../matching/offer-targets.js';
import { deleteAppDependents } from './app-children.js';

/** Candidatures NON envoyées : ce sont les seules qu'on retire quand un métier change (les envoyées restent dans l'historique). */
export const UNSENT = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'];

/** Métiers actifs d'une configuration de recherche. */
export const enabledTargetIds = (search) => (search?.targets ?? []).filter((t) => t.enabled !== false).map((t) => t.id);

/**
 * Un métier a été retiré ou désactivé : les candidatures non envoyées dont l'offre ne correspond plus à AUCUN métier actif sont supprimées.
 * Une offre qui correspond encore à un autre métier actif est conservée. Retourne le nombre supprimé.
 */
export function purgeUnsentForRemovedTargets(db, before, after) {
  const was = enabledTargetIds(before);
  const now = enabledTargetIds(after);
  const removed = was.filter((id) => !now.includes(id));
  if (!removed.length) return 0;
  const rows = db.prepare(`SELECT a.id AS app_id, j.id AS job_id, j.title, j.description FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.status IN (${UNSENT.map(() => '?').join(',')})`).all(...UNSENT);
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      const ids = targetIdsOf(r, after);
      if (!ids.some((id) => removed.includes(id)) || ids.some((id) => now.includes(id))) continue;
      deleteAppDependents(db, r.app_id);
      db.prepare('DELETE FROM applications WHERE id = ?').run(r.app_id);
      n += 1;
    }
    if (n) db.prepare("INSERT INTO state (key, value) VALUES ('search_stale', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
  })();
  return n;
}
