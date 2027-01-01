import { norm } from '../util/text.js';
import { companyKnown } from './letter.js';

/**
 * Contrôles de QUALITÉ des textes rédigés (en plus des contrôles existants : longueur, entreprise et poste cités,
 * formules interdites, garde-fou anti-invention). Chaque défaut est une phrase précise, réutilisable telle quelle
 * dans la relance unique adressée à l'IA.
 */

const words = (s) => norm(s).split(/\s+/).filter(Boolean);
const STOP = new Set(['avec', 'dans', 'pour', 'votre', 'notre', 'leurs', 'cette', 'entre', 'aussi', 'plus', 'tres', 'sont', 'etre', 'avoir', 'faire', 'mais', 'comme', 'chez', 'tout', 'tous', 'toutes', 'leur', 'nous', 'vous', 'elle', 'elles', 'dont', 'ainsi', 'afin', 'depuis', 'apres', 'avant', 'sous', 'sans', 'chaque', 'poste', 'missions', 'mission', 'profil', 'candidat', 'candidate', 'equipe', 'equipes', 'travail', 'entreprise', 'societe', 'structure', 'annonce', 'offre']);
const content = (s) => words(s).filter((w) => w.length >= 5 && !STOP.has(w));
const bodyOf = (text) => String(text).replace(/^\s*(Madame, Monsieur|Madame|Monsieur|Bonjour)[^\n]*\n+/i, '').replace(/\n\s*(Cordialement|Bien cordialement|Bien à vous)[\s\S]*$/i, '').trim();
const firstParagraph = (text) => bodyOf(text).split(/\n\s*\n/)[0] ?? '';

/** Mots propres à CETTE annonce : missions, contexte, mots-clés de l'analyse (sans les mots vides). */
export function offerSpecificWords(offer) {
  const a = offer.analysis ?? {};
  return new Set(content([...(a.missions ?? []), ...(a.context ?? []), ...(a.keywords ?? []), ...(a.mustHave ?? [])].join(' ')));
}

/** L'accroche (1er paragraphe) parle-t-elle de CETTE entreprise ou d'un élément précis de CETTE annonce ? */
export function hookIssue(text, offer) {
  const p = norm(firstParagraph(text));
  if (!p) return null;
  if (companyKnown(offer) && p.includes(norm(offer.company))) return null;
  const specific = offerSpecificWords(offer);
  if (specific.size === 0 && !companyKnown(offer)) return null; // annonce trop pauvre pour exiger plus
  if (content(p).some((w) => specific.has(w))) return null;
  return `accroche générique : la première phrase doit parler de ${companyKnown(offer) ? `« ${offer.company} » ou d'` : 'd\''}une mission précise de l'annonce`;
}

/** Au moins une preuve concrète (une réalisation de la banque de preuves reprise, ou un chiffre vérifié) ? */
export function proofIssue(text, evidence = []) {
  if (!evidence.length) return null;
  const t = norm(text);
  const tw = new Set(content(text));
  for (const x of evidence) {
    const e = x.evidence ?? x;
    const nums = String(e.text).match(/\d[\d\s.,]*\d|\d/g) ?? [];
    if (nums.some((n) => t.includes(norm(n)))) return null; // un chiffre de la preuve est repris
    const cw = [...new Set(content(e.text))];
    if (cw.length && cw.filter((w) => tw.has(w)).length / cw.length >= 0.5) return null; // la réalisation est reprise (même reformulée)
  }
  return 'aucune preuve concrète : reprenez au moins une des réalisations fournies, avec son chiffre s\'il y en a un';
}

/** Une ligne du CV recopiée mot pour mot (10 mots consécutifs identiques, ou la ligne entière si elle est plus courte) : la lettre doit raconter, pas répéter le CV. */
export function cvCopyIssue(text, profile, { run = 10, minWords = 8 } = {}) {
  const tw = words(bodyOf(text));
  const body = ` ${tw.join(' ')} `;
  for (const e of profile.experiences ?? []) {
    for (const b of e.bullets ?? []) {
      const bw = words(b.text);
      if (bw.length < minWords) continue;
      const k = Math.min(run, bw.length); // une ligne courte du CV recopiée en entier compte aussi
      for (let i = 0; i + k <= bw.length; i++) {
        if (body.includes(` ${bw.slice(i, i + k).join(' ')} `)) return `phrase recopiée du CV : « ${b.text.slice(0, 80)}${b.text.length > 80 ? '…' : ''} » (racontez-la en contexte au lieu de la recopier)`;
      }
    }
  }
  return null;
}

/** Défauts de qualité d'un texte rédigé par l'IA (bloquants : ils déclenchent la relance unique). */
export function qualityIssues(text, { offer, profile, evidence = [], copyCheck = true }) {
  return [hookIssue(text, offer), proofIssue(text, evidence), copyCheck ? cvCopyIssue(text, profile) : null].filter(Boolean);
}

// — Similarité avec les lettres précédentes (signalement, jamais bloquant)
const shingles = (text, k = 5) => {
  const w = words(bodyOf(text));
  const out = new Set();
  for (let i = 0; i + k <= w.length; i++) out.add(w.slice(i, i + k).join(' '));
  return out;
};
export function similarity(a, b) {
  const A = shingles(a), B = shingles(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Lettre trop proche d'une lettre déjà écrite pour une AUTRE offre (recruteurs qui comparent, texte « passe-partout ») :
 * renvoie la plus proche au-delà du seuil, avec l'offre concernée.
 */
export function similarToPrevious(db, text, { appId = null, field = 'cover_letter', threshold = 0.35, limit = 40 } = {}) {
  if (!text) return null;
  const col = field === 'short_message' ? 'short_message' : 'cover_letter';
  const rows = db.prepare(`SELECT a.id, a.${col} AS t, j.title, j.company FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.${col} IS NOT NULL AND a.id != ? ORDER BY a.updated_at DESC LIMIT ?`).all(appId ?? -1, limit);
  let best = null;
  for (const r of rows) {
    const s = similarity(text, r.t);
    if (s >= threshold && (!best || s > best.score)) best = { score: s, appId: r.id, title: r.title, company: r.company };
  }
  return best;
}
export const similarityNote = (s) => (s ? `très proche (${Math.round(s.score * 100)} %) de la lettre écrite pour « ${s.title}${s.company ? ` · ${s.company}` : ''} » : personnalisez davantage` : null);
