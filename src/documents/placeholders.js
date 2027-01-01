/**
 * Emplacements à compléter dans un modèle de lettre écrit à la main : « X », « XXX », « [poste] », « [nom de l'institution] »…
 * Remplacés par le poste et l'institution de l'offre, selon les mots qui précèdent. Ce qui ne peut pas l'être est signalé
 * (jamais laissé silencieusement dans la lettre).
 */

const POSTE_WORDS = /(poste|offre|emploi|fonction|candidature|recrutement|mission|annonce|en tant que|comme|intitulé)\s*(?:de|d['’]|du|des|d['’]un|d['’]une|:)?\s*$/i;
const ENTREPRISE_WORDS = /(chez|rejoindre|intégrer|au sein\s*(?:de|du|de la|des|d['’])?|de la part\s*(?:de|du)?|auprès\s*(?:de|du)?|l['’]institution|la structure|l['’]entreprise|l['’]organisme|la collectivité|l['’]établissement|la société|la mairie|la ville|la commune|le département|la région|l['’]employeur|équipes?\s*(?:de|du|d['’])?)\s*(?:de|du|de la|d['’])?\s*$/i;
const BRACKET_POSTE = /poste|intitul|fonction|offre|emploi|métier|mission/i;
const BRACKET_ENTREPRISE = /institution|entreprise|structure|collectivit|organisme|mairie|société|employeur|établissement|organisation|nom de l/i;

const BARE_X = /(^|[\s(«"'’])(X{1,3})(?=[\s.,;:)»"'’!?]|$)/g;
const BRACKETED = /[\[(<]\s*([^\]\)>\n{}]{1,60}?)\s*[\])>]/g;

/** Quel type d'emplacement est-ce, d'après ce qui précède ? 'poste' | 'entreprise' | null. */
function kindBefore(before) {
  const ctx = before.slice(-60);
  if (POSTE_WORDS.test(ctx)) return 'poste';
  if (ENTREPRISE_WORDS.test(ctx)) return 'entreprise';
  return null;
}

/** Remplace les emplacements reconnus ; l'inconnu (« X » isolé sans contexte) est lu comme l'institution la première fois. */
export function fillPlaceholders(text, { poste = '', entreprise = '' } = {}) {
  let out = String(text ?? '');
  const values = { poste, entreprise };
  // [poste], (nom de l'institution), {X}… : le mot entre crochets dit de quoi il s'agit
  out = out.replace(BRACKETED, (m, inner) => {
    const t = inner.trim();
    if (/^X{1,3}$/.test(t)) return m; // traité plus bas selon le contexte
    if (BRACKET_POSTE.test(t) && !BRACKET_ENTREPRISE.test(t) && poste) return poste;
    if (BRACKET_ENTREPRISE.test(t) && entreprise) return entreprise;
    return m;
  });
  // [X] / (X) : contexte avant le crochet
  out = out.replace(/[\[(<]\s*X{1,3}\s*[\])>]/g, (m, offset, whole) => {
    const kind = kindBefore(whole.slice(0, offset)) ?? 'entreprise';
    return values[kind] || m;
  });
  // X seul, selon les mots qui précèdent
  out = out.replace(BARE_X, (m, lead, _x, offset, whole) => {
    const kind = kindBefore(whole.slice(0, offset + lead.length)) ?? 'entreprise';
    return values[kind] ? `${lead}${values[kind]}` : m;
  });
  return out;
}

/** Emplacements encore présents (à signaler à l'utilisateur). */
export function leftoverPlaceholders(text) {
  const s = String(text ?? '');
  const found = new Set();
  for (const m of s.matchAll(BARE_X)) found.add(m[2]);
  for (const m of s.matchAll(/[\[(<]\s*(X{1,3}|[^\]\)>\n{}]{0,40}\b(?:poste|institution|entreprise|structure|collectivité|organisme|nom)\b[^\]\)>\n{}]{0,30})\s*[\])>]/gi)) found.add(`[${m[1].trim()}]`);
  for (const m of s.matchAll(/\[\s*([^\]\n]{0,80}\b(?:compléter|préciser|remplir|renseigner)\b[^\]\n]{0,80})\]/gi)) found.add(`[${m[1].trim()}]`);
  if (/_{3,}/.test(s)) found.add('___');
  if (/\{\{[^}]+\}\}/.test(s)) found.add('{{…}}');
  return [...found];
}
