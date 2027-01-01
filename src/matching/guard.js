import { norm } from '../util/text.js';
import { TAXONOMY } from '../profile/taxonomy.js';

/**
 * Garde-fou « ne jamais inventer » pour tout texte généré (explications, lettres, e-mails).
 * `declared` : texte écrit par le candidat lui-même (modèle de lettre, informations à réutiliser) — traité comme une source.
 * Signale :
 *  - un nombre (≥ 2 chiffres, ou « 5 262 » …) qui n'est ni dans le profil ni dans l'offre ;
 *  - un employeur / diplôme absent ; un outil nommé que le candidat n'a pas (Photoshop, InDesign…) ;
 *  - une affirmation de niveau de langue non vérifiée.
 */
export function profileCorpus(profile) {
  return [
    profile.identity?.full_name,
    profile.headline,
    profile.summary,
    ...profile.experiences.flatMap((e) => [e.employer, e.title, e.location, e.start, e.end, ...e.bullets.map((b) => b.text)]),
    ...profile.education.flatMap((d) => [d.degree, d.details, d.start, d.end]),
    ...(profile.skills.key ?? []),
    ...(profile.skills.tools ?? []),
    ...profile.languages.flatMap((l) => [l.name, l.level]),
  ]
    .filter((x) => x != null)
    .join('\n');
}

// mots qui prennent une majuscule en français sans être des noms propres (début de puce, titres…) — liste volontairement courte
const COMMON = new Set(['vous', 'votre', 'vos', 'je', 'mon', 'ma', 'mes', 'cette', 'cet', 'ce', 'ces', 'notre', 'nos', 'le', 'la', 'les', 'un', 'une', 'des', 'chez', 'dans', 'pour', 'avec', 'sans', 'sur', 'comme']);
const isCommonCapitalised = (w) => COMMON.has(w);

// extraction ligne par ligne : deux nombres de champs voisins ne doivent jamais fusionner (« 40 000 » puis « 92 »)
const numbers = (s) => String(s).split(/\r?\n/).flatMap((line) => [...line.matchAll(/\d[\d ,.\u00a0]*\d|\d/g)].map((m) => m[0].replace(/[\s.,\u00a0]/g, ''))).filter((n) => n.length >= 2);

/** Retire salutation, formule de politesse finale et signature : ce ne sont pas des affirmations. */
export function stripEnvelope(text) {
  return String(text)
    .replace(/^\s*(Madame,?\s*Monsieur|Bonjour|Madame|Monsieur)[^\n]*\n/i, '')
    .replace(/\n[^\S\n]*(Cordialement|Bien cordialement|Respectueusement|Sincères salutations|Bien à vous)[\s\S]*$/i, '');
}

export function findUnsupportedClaims(rawText, { profile, offer, declared = '' }) {
  const text = stripEnvelope(rawText);
  const issues = [];
  const knownRaw = `${profileCorpus(profile)}\n${declared}\n${offer?.title ?? ''}\n${offer?.company ?? ''}\n${offer?.description ?? ''}\n${offer?.location ?? ''}\n${offer?.salary ?? ''}`;
  const known = norm(knownRaw);
  const knownNums = new Set(numbers(knownRaw)); // sur le texte brut : norm() supprime les sauts de ligne qui séparent les champs
  for (const n of numbers(text)) if (!knownNums.has(n) && !/^(19|20)\d{2}$/.test(n)) issues.push(`nombre non vérifiable : ${n}`);
  for (const y of String(text).match(/\b(19|20)\d{2}\b/g) ?? []) if (!known.includes(y)) issues.push(`année non vérifiable : ${y}`);
  // Noms propres en milieu de phrase (employeurs, organisations, outils) absents du profil et de l'offre
  const ALLOWED = new Set(['madame', 'monsieur', 'bonjour', 'merci', 'cordialement', 'france', 'paris', 'ile', 'de', 'france', 'rse', 'cdi', 'cdd', 'kpi', 'ats', 'cv', 'ia', 'seo', 'linkedin', 'canva', 'rh', 'it', 'btob', 'btoc']);
  for (const m of String(text).matchAll(/(?<=[^.!?\n]\s)([A-ZÀ-ÖØ-Ý][\p{L}'’-]{2,})/gu)) {
    const w = norm(m[1]);
    if (!ALLOWED.has(w) && !known.includes(w) && !isCommonCapitalised(w)) issues.push(`nom propre non vérifiable : ${m[1]}`);
  }
  const t = ` ${norm(text)} `;
  const profileNorm = norm(`${profileCorpus(profile)}\n${declared}`); // une déclaration du candidat (modèle, informations) vaut preuve
  for (const tool of TAXONOMY.filter((x) => x.kind === 'tool')) {
    const alias = tool.aliases.find((a) => a.length > 3 && t.includes(` ${a} `));
    if (alias && !profileNorm.includes(alias) && !(profile.skills.confirmed_by_candidate ?? []).includes(tool.id)) {
      // un outil cité dans l'offre peut être repris comme « demandé », mais pas comme compétence du candidat
      if (!offer || !norm(offer.description ?? '').includes(alias)) issues.push(`outil non présent dans vos CV : ${tool.label}`);
      else if (new RegExp(`(je maitrise|maitrisant|expert|competent|experience (?:de|avec|sur)|utilise)[^.]{0,40}${alias}`).test(t)) issues.push(`outil attribué au candidat sans preuve : ${tool.label}`);
    }
  }
  return [...new Set(issues)];
}
