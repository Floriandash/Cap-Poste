import { norm } from '../util/text.js';

/**
 * CIBLAGE : les métiers recherchés (config « targets » : intitulés acceptés + mots-clés) servent de filtre AVANT tout calcul coûteux.
 *  - strict : l'intitulé de l'offre doit contenir un intitulé ou un mot-clé d'un métier recherché ;
 *  - normal : idem dans l'intitulé OU le début de la description (par défaut) ;
 *  - broad  : aucun filtre (tout ce qui arrive des sources est conservé).
 * La comparaison ignore accents, casse, féminin / pluriel (« chargée de communication » = « chargé de communication »), « (H/F) » et codes de référence.
 */

/** Intitulé nettoyé : sans « (H/F) », « (e) », ni préfixe de référence (« MAE_xxxx - »). */
export function cleanTitle(t) {
  return String(t ?? '')
    .replace(/^[A-Z]{2,8}[_-][\w-]{6,}\s*[-–]\s*/, '')
    .replace(/\((?:e|es|se|ère|rice|euse|trice)\)/gi, '')
    .replace(/\(?\b(?:h\s*\/\s*f|f\s*\/\s*h|h-f|f-h)\b\)?/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const stem = (w) => (w.length > 4 ? w.replace(/(?:e+s?|s|x)$/, '') : w);
/** Accord inclusif « Chargé.e », « Chargé·e », « Chef.fe » : la forme masculine seule compte pour le ciblage (affichage inchangé). */
const dropInclusiveEnding = (s) => s.replace(/(\p{L}{3,})[.·](?:ée?|ère|fe|e)(?!\p{L})/giu, '$1');
/** Texte normalisé en mots « racinés », entouré d'espaces, pour une recherche de phrases exacte. */
export const stemmed = (text) => ` ${norm(dropInclusiveEnding(cleanTitle(text))).split(' ').filter(Boolean).map(stem).join(' ')} `;

export function targetPhrases(target) {
  return [...new Set([...(target.titles ?? []), ...(target.keywords ?? [])].map((p) => stemmed(p).trim()).filter((p) => p.length >= 3))];
}

/** Métiers recherchés dont un intitulé / mot-clé figure dans le texte. @returns {{id,label,hits,title:boolean}[]} trié par pertinence */
export function matchingTargets(offer, search) {
  const title = stemmed(offer.title);
  const head = stemmed(String(offer.description ?? '').slice(0, 800));
  const out = [];
  for (const t of search?.targets ?? []) {
    const phrases = targetPhrases(t);
    const inTitle = phrases.filter((p) => title.includes(` ${p} `));
    const inHead = phrases.filter((p) => head.includes(` ${p} `));
    if (inTitle.length || inHead.length) out.push({ id: t.id, label: t.label ?? t.id, hits: inTitle.length * 3 + inHead.length, title: inTitle.length > 0 });
  }
  return out.sort((a, b) => b.hits - a.hits);
}

/** L'offre correspond-elle aux métiers recherchés (selon le mode de ciblage) ? */
export function passesRelevance(offer, search) {
  const mode = search?.relevance ?? 'normal';
  const hasTargets = (search?.targets ?? []).length > 0;
  if (mode === 'broad' || !hasTargets) return { ok: true, target: null };
  const m = matchingTargets(offer, search);
  const hit = mode === 'strict' ? m.find((x) => x.title) : m[0];
  return hit ? { ok: true, target: hit } : { ok: false, target: null, reason: mode === 'strict' ? 'intitulé hors des métiers recherchés' : 'hors des métiers recherchés' };
}
