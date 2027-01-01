import { norm } from '../util/text.js';
import { skillById } from '../profile/taxonomy.js';
import { yearsOfExperience } from '../profile/years.js';

const BUSINESS_TITLE = /(business develop|developpeu?r?s?e? commercial|developpement commercial|charge(e)? d affaires|ingenieur(e)? d affaires|ingenieur(e)? commercial|sales|\bsdr\b|\bbdr\b|account (executive|manager)|commercial|vente|prospect|key account|attache(e)? commercial)/;
const COMM_TITLE = /(communication|\bcom\b|community|contenu|redact|presse|editorial|social media|digital|relations publiques|marque employeur)/;

/** Domaine d'une offre : « business » (développement commercial), « communication » ou « other ». Déterminé d'abord par l'intitulé. */
export function domainOf(offer) {
  const t = norm(offer.title);
  if (BUSINESS_TITLE.test(t) && !/communication/.test(t)) return 'business';
  if (COMM_TITLE.test(t)) return 'communication';
  const d = norm(String(offer.description ?? '').slice(0, 2500));
  const sales = (d.match(/prospection|vente|negociation|portefeuille|objectifs commerciaux|closing|business development/g) ?? []).length;
  const comm = (d.match(/communication|redaction|reseaux sociaux|relations presse|contenus/g) ?? []).length;
  if (sales >= 3 && sales > comm) return 'business';
  if (comm >= 3) return 'communication';
  return 'other';
}

/**
 * Années d'expérience PERTINENTES pour le domaine : en développement commercial, seules comptent les expériences où une compétence
 * de vente est attestée (des années de communication ne valent pas des années de vente). Autres domaines : total.
 */
export function relevantYears(profile, offer) {
  const domain = domainOf(offer);
  if (domain === 'other') return { years: profile.experience_years_estimate ?? 0, domain, scope: 'total' };
  const isSales = (id) => skillById(id)?.group === 'vente';
  const exps = profile.experiences.filter((e) => ((e.skills ?? []).some(isSales)) === (domain === 'business'));
  return { years: yearsOfExperience(exps), domain, scope: domain === 'business' ? 'en vente / développement commercial' : 'en communication' };
}
