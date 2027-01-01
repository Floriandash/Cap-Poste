/**
 * Genre du candidat, déduit du CV (civilité en tête de document : Madame / Mme, Monsieur / M.).
 * Sert à accorder la lettre. Aucune déduction à partir du prénom. null si le CV ne le dit pas.
 */
export function detectGender(text = '') {
  const head = String(text).slice(0, 600);
  if (/\b(Madame|Mme|Mademoiselle|Mlle)\b/.test(head)) return 'féminin';
  if (/\b(Monsieur|M\.)(?=\s)/.test(head)) return 'masculin';
  return null;
}
