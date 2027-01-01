import { htmlToText } from '../util/text.js';

/**
 * @typedef {Object} Offer
 * @property {string} source        'francetravail' | 'manual:<site>' | 'careersite:<nom>'
 * @property {string=} sourceId
 * @property {string=} url
 * @property {string} title
 * @property {string=} company
 * @property {string=} location
 * @property {string=} insee
 * @property {number=} latitude
 * @property {number=} longitude
 * @property {string=} contractType  'CDI' | 'CDD' | autre
 * @property {string=} salary
 * @property {string=} description
 * @property {string[]=} skills
 * @property {string=} experience
 * @property {string=} remote
 * @property {string=} publishedAt   ISO
 * @property {string=} contactEmail  uniquement si publié dans l'offre
 * @property {string=} applyUrl
 * @property {object=} raw
 */

export function normalizeContract(s) {
  const n = String(s ?? '').toUpperCase();
  if (/\bCDI\b|DUR[ÉE]E IND[ÉE]TERMIN[ÉE]E|PERMANENT/.test(n)) return 'CDI';
  if (/\bCDD\b|DUR[ÉE]E D[ÉE]TERMIN[ÉE]E|TEMPORAIRE|FIXED/.test(n)) return 'CDD';
  if (/INT[ÉE]RIM|\bMIS\b|\bTTI\b/.test(n)) return 'INTERIM';
  if (/STAGE/.test(n)) return 'STAGE';
  if (/ALTERNANCE|APPRENTISSAGE|PROFESSIONNALISATION/.test(n)) return 'ALTERNANCE';
  if (/FREELANCE|IND[ÉE]PENDANT|LIB\b/.test(n)) return 'FREELANCE';
  return n ? n : null;
}

const KNOWN_CONTRACTS = new Set(['CDI', 'CDD', 'INTERIM', 'STAGE', 'ALTERNANCE', 'FREELANCE']);
/** Premier type de contrat RECONNU parmi plusieurs textes (sinon null : un libellé inconnu ne doit pas faire écarter l'offre). */
export function knownContract(...texts) {
  for (const t of texts) {
    const c = normalizeContract(t);
    if (KNOWN_CONTRACTS.has(c)) return c;
  }
  return null;
}

export const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/; // longueurs bornées : temps maîtrisé sur un texte piégé

export function detectRemote(text) {
  const t = String(text ?? '').toLowerCase();
  if (/(t[ée]l[ée]travail|remote|travail [àa] distance)/.test(t)) {
    if (/(100 ?%|full remote|totalit[ée]|enti[èe]rement|complet)/.test(t)) return 'télétravail complet';
    return 'télétravail possible';
  }
  return null;
}

export { htmlToText };
