import { norm } from '../util/text.js';

/** Les trois choix proposés au candidat : aucune lettre, un message court, ou une vraie lettre détaillée. */
export const LETTER_MODES = { none: 'Aucune', short: 'Court (message de motivation)', full: 'Détaillé (vraie lettre)' };

/** L'ancien mode « long » (service public) devient « détaillé » : les choix déjà enregistrés restent valables. */
export const normalizeLetterMode = (mode) => (mode === 'long' ? 'full' : mode);

const NO_LETTER = /(sans lettre|pas de lettre|lettre (de motivation )?(non|pas) (requise|obligatoire|necessaire|exigee)|cv uniquement|uniquement (votre |un )?cv|envoyez (simplement )?(votre )?cv (seul|uniquement))/;

const PUBLIC = /(service public|emploi-territorial|fonction publique|place-ep-recrute|talent-soft|territorial|mairie|ville de |conseil (departemental|regional|municipal)|departement|prefecture|ministere|centre hospitalier|\bchu\b|hopital|communaute (urbaine|d'agglomeration|de communes)|metropole|collectivite|etablissement public|universite|\bcnrs\b|inria)/;

/** Canal de candidature d'une offre : « public » (fonction publique), « jobboard » (Indeed, LinkedIn, HelloWork…), « direct » (e-mail d'un recruteur) ou « autre ». */
export function channelOf(offer) {
  const src = norm(String(offer.source ?? ''));
  let raw = offer.raw ?? offer.rawMeta ?? {};
  if (typeof raw === 'string') try { raw = JSON.parse(raw); } catch { raw = {}; }
  const hay = norm(`${src} ${offer.url ?? ''} ${offer.company ?? ''} ${raw?.attribution ?? ''}`);
  if (PUBLIC.test(hay)) return 'public';
  if (/^(jobspy|alerts|jooble)/.test(src) || /(indeed|linkedin|hellowork|glassdoor|welcome to the jungle|jobijoba|meteojob|monster)/.test(`${hay} ${norm(String(raw?.via ?? ''))}`)) return 'jobboard';
  if (offer.contact_email || offer.contactEmail) return 'direct';
  return 'autre';
}

/**
 * Recommandation DÉTERMINISTE de la longueur de lettre, selon l'annonce et le canal :
 *  - l'annonce dit de ne pas en joindre → aucune ;
 *  - fonction publique (Choisir le service public, Emploi-Territorial…) → longue : on y attend une lettre développée ;
 *  - job board (Indeed, LinkedIn, HelloWork, alertes…) → courte : lue vite, souvent facultative ;
 *  - envoi direct à un recruteur → complète ; l'annonce l'exige et la correspondance est très bonne → complète ;
 *  - sinon → courte.
 */
export function recommendLetterMode(offer) {
  const t = norm(`${offer.title ?? ''}\n${offer.description ?? ''}`);
  if (NO_LETTER.test(t)) return { mode: 'none', reason: "l'annonce indique qu'aucune lettre n'est nécessaire" };
  return { mode: 'full', reason: 'une lettre de motivation et un message court sont préparés pour chaque offre' };
}

/** Mode retenu pour une candidature : choix du candidat s'il existe, sinon recommandation. */
export function effectiveLetterMode(app, offer) {
  // plus de choix de longueur : un message court ET une lettre sont préparés pour chaque offre (sauf « aucune lettre » demandée par l'annonce, ou choisie)
  if (app.letter_mode === 'none') return { mode: 'none', reason: 'choisi par vous', chosen: true };
  return { ...recommendLetterMode(offer, app.match_score ?? 0), chosen: false };
}
