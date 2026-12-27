/**
 * « AVEZ-VOUS DES NOUVELLES ? » : une candidature envoyée depuis longtemps, sans réponse enregistrée. L'outil pose la question à partir
 * de trois semaines, puis RETIRE DU SUIVI toute seule la candidature restée muette (deux mois par défaut, réglable) : statut « Clôturée »,
 * rien n'est effacé, chacune se remet dans le suivi en un clic, et une réponse reçue plus tard est quand même signalée.
 */
import * as A from './applications.js';
import { logEvent } from './events.js';
import { fillFromAds } from './contacts.js';
import { CONTACT_COLUMNS, SILENT_DAYS } from './tracking.js';

/** Première question 3 semaines après l'envoi, puis 3 semaines après chaque « j'attends encore ». */
export const ASK_DAYS = SILENT_DAYS;
/** Délais proposés dans Réglages, « Suivi ». 0 : jamais. */
export const QUIET_CHOICES = [[30, 'Après 1 mois'], [60, 'Après 2 mois'], [90, 'Après 3 mois'], [0, 'Jamais : je le fais moi-même']];
export const quietLabel = (days) => (days ? `après ${days / 30} mois` : 'jamais');
const known = (v) => QUIET_CHOICES.some(([d]) => String(d) === String(v));
const QUIET_DEFAULT = 60;
/** Une candidature ancienne que vous venez de saisir reste au moins une semaine dans le suivi. */
const GRACE_DAYS = 7;
const iso = (now, days) => new Date(now.getTime() - days * 86400_000).toISOString();

const KEY = 'suivi-sans-nouvelles';
/** Délai de sortie automatique, en jours (0 : jamais). */
export function quietDays(db) {
  try {
    const v = JSON.parse(db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY)?.value ?? '{}').days;
    return known(v) ? Number(v) : QUIET_DEFAULT;
  } catch { return QUIET_DEFAULT; }
}
export function saveQuietDays(db, value) {
  if (!known(value)) throw new A.WorkflowError('Choisissez un délai dans la liste.');
  db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(KEY, JSON.stringify({ days: Number(value) }), new Date().toISOString());
}

const OPEN = "a.status = 'APPLIED' AND a.response_at IS NULL AND a.applied_at IS NOT NULL";
const LAST_WORD = "MAX(a.applied_at, COALESCE(a.relance_at, ''), COALESCE((SELECT MAX(e.at) FROM app_events e WHERE e.application_id = a.id AND e.kind = 'nouvelles'), ''))";
/** Dernier geste de votre part : une étape notée, une relance ou une remise dans le suivi fait repartir le délai. */
const LAST_MOVE = "MAX(a.applied_at, COALESCE(a.relance_at, ''), COALESCE(a.call_at, ''), COALESCE((SELECT MAX(e.at) FROM app_events e WHERE e.application_id = a.id AND e.kind IN ('nouvelles','correction','relance','appel')), ''))";
const ENTERED = "COALESCE((SELECT MAX(e.at) FROM app_events e WHERE e.application_id = a.id AND e.kind = 'status' AND e.to_status = 'APPLIED'), a.applied_at)";
const NAMES = 'a.id AS app_id, a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title, a.applied_at';

/** Candidatures pour lesquelles poser la question, les plus anciennes d'abord. @returns {{ items: object[], total: number }} */
export function newsToAsk(db, now = new Date(), { limit = 200 } = {}) {
  const where = `WHERE ${OPEN} AND ${LAST_WORD} <= ?`;
  const items = db.prepare(`SELECT ${NAMES}, a.relance_at, j.url, ${CONTACT_COLUMNS} FROM applications a JOIN job_offers j ON j.id = a.job_id ${where} ORDER BY a.applied_at LIMIT ?`)
    .all(iso(now, ASK_DAYS), limit).map((r) => ({ ...r, days: Math.floor((now - new Date(r.applied_at)) / 86400_000) }));
  return { items, total: db.prepare(`SELECT COUNT(*) c FROM applications a ${where}`).get(iso(now, ASK_DAYS)).c };
}

const BY_YOU = 'sans suite : pas de nouvelle';
const OLDER = 'classée sans suite : aucune réponse reçue'; // libellé des versions précédentes
export const BY_ITSELF = 'sans suite : retirée du suivi toute seule, pas de nouvelle';

/** Votre réponse à la question. @returns {string} message à afficher */
export function answerNews(ctx, jobId, value) {
  const app = A.getApplicationByJob(ctx.db, jobId);
  if (!app) throw new A.WorkflowError('Candidature introuvable');
  if (app.status !== 'APPLIED' || app.response_at) throw new A.WorkflowError('Cette candidature a déjà une réponse enregistrée.');
  switch (value) {
    case 'refus':
      A.recordOutcome(ctx, jobId, { type: 'REFUSAL' });
      return 'Refus noté.';
    case 'entretien':
      A.recordOutcome(ctx, jobId, { type: 'INTERVIEW' });
      return 'Bravo ! Entretien noté : ajoutez la date dans la fiche.';
    case 'rien':
      A.setStatus(ctx, jobId, 'CLOSED', { note: BY_YOU });
      return 'Retirée du suivi. Si une réponse arrive, elle sera quand même signalée.';
    case 'attendre':
      logEvent(ctx.db, app.id, 'nouvelles', { detail: 'j’attends encore' });
      return 'C’est noté : la question reviendra dans 3 semaines.';
    default:
      throw new A.WorkflowError('Réponse inconnue.');
  }
}

/** « Pas de nouvelle » pour toutes celles où la question est posée. @returns {number} */
export function closeAsked(ctx, now = new Date()) {
  const rows = newsToAsk(ctx.db, now, { limit: 5000 }).items;
  ctx.db.transaction(() => { for (const r of rows) A.setStatus(ctx, r.job_id, 'CLOSED', { note: BY_YOU }); })();
  return rows.length;
}

/** Retire du suivi les candidatures restées muettes au-delà du délai choisi. @returns {number} */
export function closeQuiet(ctx, now = new Date()) {
  const days = quietDays(ctx.db);
  if (!days) return 0;
  const rows = ctx.db.prepare(`SELECT a.job_id FROM applications a WHERE ${OPEN} AND ${LAST_MOVE} <= ? AND ${ENTERED} <= ?`).all(iso(now, days), iso(now, GRACE_DAYS));
  if (rows.length) ctx.db.transaction(() => { for (const r of rows) A.setStatus(ctx, r.job_id, 'CLOSED', { note: BY_ITSELF }); })();
  return rows.length;
}

/** Candidatures sorties du suivi faute de nouvelles, la dernière d'abord. `auto` : retirée sans clic de votre part. */
export const quietlyClosed = (db, { limit = 200 } = {}) => db.prepare(`SELECT ${NAMES}, e.at AS closed_at, e.detail = ? AS auto
  FROM applications a JOIN job_offers j ON j.id = a.job_id
  JOIN app_events e ON e.id = (SELECT MAX(x.id) FROM app_events x WHERE x.application_id = a.id AND x.to_status = 'CLOSED')
  WHERE a.status = 'CLOSED' AND a.applied_at IS NOT NULL AND e.detail IN (?, ?, ?) ORDER BY e.at DESC, a.applied_at LIMIT ?`).all(BY_ITSELF, BY_ITSELF, BY_YOU, OLDER, limit);

/** Remet une candidature dans le suivi : le délai repart de zéro. */
export function backToTracking(ctx, jobId) {
  const app = A.getApplicationByJob(ctx.db, jobId);
  if (app?.status !== 'CLOSED' || !app.applied_at) throw new A.WorkflowError('Cette candidature est déjà dans le suivi.');
  A.reopen(ctx, jobId);
  logEvent(ctx.db, app.id, 'nouvelles', { detail: 'remise dans le suivi' });
}

/** Entretien du suivi, à l'ouverture d'une page : coordonnées écrites dans l'annonce, puis candidatures muettes. Aucun réseau. */
export function tendTracking(ctx, now = new Date()) {
  return { contacts: fillFromAds(ctx.db, now), closed: closeQuiet(ctx, now) };
}
