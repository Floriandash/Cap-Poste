import { nb } from '../util/accord.js';
import { targetIdsOf } from '../matching/offer-targets.js';
import { enabledTargetIds } from './targets.js';
import { passesLocation } from '../util/geo.js';
import { deleteAppDependents, deleteOffer } from './app-children.js';

/**
 * Suppression d'OFFRES NON TRAITÉES (jamais une candidature envoyée) : la candidature, toutes ses données liées (brouillons, versions,
 * contacts…) et l'offre elle-même si plus aucune candidature ne la référence. Utilisé quand un CV est retiré ou quand une offre
 * est hors zone pour les réglages actuels.
 */
const UNSENT = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'];

/** Supprime les candidatures non envoyées `appIds` (et leurs données liées), puis les offres devenues orphelines. */
export function dropUnsentApplications(db, appIds) {
  if (!appIds.length) return { applications: 0, offers: 0 };
  const jobIds = [];
  let applications = 0;
  let offers = 0;
  db.transaction(() => {
    for (const id of appIds) {
      const row = db.prepare('SELECT job_id, status FROM applications WHERE id = ?').get(id);
      if (!row || !UNSENT.includes(row.status)) continue; // une candidature envoyée n'est JAMAIS supprimée ici
      deleteAppDependents(db, id);
      db.prepare('DELETE FROM applications WHERE id = ?').run(id);
      jobIds.push(row.job_id);
      applications++;
    }
    for (const jobId of jobIds) {
      if (db.prepare('SELECT 1 FROM applications WHERE job_id = ?').get(jobId)) continue;
      offers += deleteOffer(db, jobId);
    }
  })();
  return { applications, offers };
}

/** Offres NON TRAITÉES hors zone pour les réglages actuels (départements / distance) : retirées à l'actualisation. */
export function dropOutOfZone(ctx) {
  const rows = ctx.db.prepare(`SELECT a.id, j.location, j.insee, j.remote, j.source FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.kept_at IS NULL AND a.status IN ('${UNSENT.join("','")}')`).all();
  const policy = ctx.config.search.location;
  const ids = rows.filter((r) => !String(r.source ?? '').startsWith('manual') && !passesLocation({ location: r.location, insee: r.insee, remote: r.remote }, policy).ok).map((r) => r.id);
  const out = dropUnsentApplications(ctx.db, ids);
  if (out.applications) ctx.logger?.log({ source: 'search', action: 'scope.zone', result: nb`${out.applications} offre(s) hors zone retirée(s) (non traitées)` });
  return out;
}

/**
 * Repartir à zéro pour la RECHERCHE : retire les offres trouvées mais pas encore candidatées (découvertes, à relire, prêtes).
 * Gardé : les candidatures approuvées, en cours, envoyées, les CV, le profil et les réglages. Les offres saisies à la main (« manual ») et celles gardées pour plus tard restent.
 */
const RESET_STATUSES = ['DISCOVERED', 'REVIEW', 'READY'];
const resetCandidates = (db) => db.prepare(`SELECT a.id FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.status IN ('${RESET_STATUSES.join("','")}') AND COALESCE(j.source, '') NOT LIKE 'manual%' AND a.kept_at IS NULL`).all().map((r) => r.id);

export const countSearchResetOffers = (db) => resetCandidates(db).length;

export function resetSearchOffers(db) {
  return dropUnsentApplications(db, resetCandidates(db));
}

/**
 * Actualisation : une candidature NON envoyée dont l'offre ne correspond plus à AUCUN métier actif (mots-clés modifiés, métier
 * désactivé) disparaît avant la nouvelle recherche. Les offres saisies à la main, celles gardées pour plus tard
 * et les candidatures envoyées ne sont jamais touchées.
 */
export function dropOutOfTargets(ctx) {
  const enabled = enabledTargetIds(ctx.config.search);
  if (!enabled.length) return { applications: 0, offers: 0 };
  const rows = ctx.db.prepare(`SELECT a.id, j.title, j.description, j.source FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.kept_at IS NULL AND a.status IN ('${UNSENT.join("','")}')`).all();
  const ids = rows.filter((r) => !String(r.source ?? '').startsWith('manual') && !targetIdsOf(r, ctx.config.search).some((id) => enabled.includes(id))).map((r) => r.id);
  return dropUnsentApplications(ctx.db, ids);
}
