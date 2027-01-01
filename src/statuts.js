/**
 * RÉFÉRENTIEL UNIQUE DES STATUTS d'une candidature. Tous les écrans, exports et statistiques lisent ces libellés : aucun autre fichier
 * n'en définit. Les codes sont ceux enregistrés en base (colonne applications.status) et ne changent pas.
 *
 * Les états CALCULÉS (à relancer, sans réponse, entretien à venir…) ne sont pas des statuts : ils se déduisent des dates (src/tracking.js)
 * et ne sont jamais enregistrés.
 */
export const STATUTS = [
  { code: 'DISCOVERED', label: 'À examiner', plural: 'À examiner', hint: 'Offres trouvées, pas encore retenues', phase: 'avant', tone: 'neutral' },
  { code: 'REVIEW', label: 'À préparer', plural: 'À préparer', hint: 'Retenues : CV et lettre à préparer', phase: 'avant', tone: 'neutral' },
  { code: 'READY', label: 'Prête', plural: 'Prêtes', hint: 'Dossier rédigé, à relire et à valider', phase: 'avant', tone: 'todo' },
  { code: 'APPROVED', label: 'Validée', plural: 'Validées', hint: 'Relues par vous, pas encore envoyées', phase: 'avant', tone: 'todo' },
  { code: 'APPLIED', label: 'Envoyée', plural: 'Envoyées', hint: 'En attente de réponse', phase: 'envoyee', tone: 'info' },
  { code: 'INTERVIEW', label: 'Entretien', plural: 'Entretiens', hint: 'Entretien proposé, planifié ou passé', phase: 'envoyee', tone: 'good' },
  { code: 'OFFER', label: 'Offre reçue', plural: 'Offres reçues', hint: 'Une proposition d’embauche vous a été faite', phase: 'envoyee', tone: 'good' },
  { code: 'REJECTED', label: 'Refusée', plural: 'Refusées', hint: 'Refus reçu', phase: 'fin', tone: 'bad' },
  { code: 'CLOSED', label: 'Clôturée', plural: 'Clôturées', hint: 'Écartée ou archivée par vous', phase: 'fin', tone: 'neutral' },
];
const BY_CODE = new Map(STATUTS.map((s) => [s.code, s]));

/** Code → libellé. */
export const STATUT_LABELS = Object.fromEntries(STATUTS.map((s) => [s.code, s.label]));
export const statutLabel = (code) => BY_CODE.get(code)?.label ?? String(code ?? '?');
export const statutOf = (code) => BY_CODE.get(code) ?? null;
export const isStatut = (code) => BY_CODE.has(code);

/** Statuts d'une candidature réellement envoyée (y compris terminée par un refus). */
export const SENT_STATUTS = ['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'];
/** Candidatures en cours chez l'employeur. */
export const ACTIVE_STATUTS = ['APPLIED', 'INTERVIEW', 'OFFER'];

/** Type de réponse reçue → statut PROPOSÉ (jamais appliqué sans l'accord de l'utilisateur). */
export const SUGGESTED_BY_CATEGORY = { REFUSAL: 'REJECTED', INTERVIEW: 'INTERVIEW', OFFER: 'OFFER' };

/**
 * Statuts vers lesquels l'utilisateur peut CORRIGER une candidature à la main.
 * « Validée » n'est jamais proposé (une validation passe par la relecture), « Envoyée » seulement si un envoi a bien été enregistré.
 */
export function correctionTargets(app) {
  if (!app) return [];
  const all = app.applied_at ? ['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED', 'CLOSED'] : ['DISCOVERED', 'REVIEW', ...(app.cv_resume_id ? ['READY'] : []), 'CLOSED'];
  return all.filter((s) => s !== app.status);
}
