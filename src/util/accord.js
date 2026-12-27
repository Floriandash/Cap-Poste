/**
 * Accord du pluriel : « 3 offre(s) reçue(s) » devient « 3 offres reçues », « 1 offre(s) » devient « 1 offre ».
 * Seul le texte écrit dans le code est accordé, d'après le dernier nombre inséré avant lui : une valeur insérée (annonce, lettre, nom) n'est jamais touchée.
 */
const MARK = /(\p{L})\((e?s)\)/gu;
const count = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d[\d\s\u202f]*$/.test(v) ? Number(v.replace(/\D/g, '')) : null);

export function accorder(strings, vals) {
  let n = null;
  return strings.map((s, i) => {
    if (i) n = count(vals[i - 1]) ?? n;
    return n === null || !s.includes('s)') ? s : s.replace(MARK, (_, c, end) => (n > 1 ? c + end : c));
  });
}

/** Gabarit de texte simple, accordé : nb`${n} tâche(s) ajoutée(s)`. */
export const nb = (strings, ...vals) => accorder(strings, vals).map((s, i) => s + (i < vals.length ? String(vals[i] ?? '') : '')).join('');
