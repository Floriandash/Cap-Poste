/**
 * CE QUE LIT LE ROBOT DE TRI (ATS) : le texte brut de votre CV, tel qu'un logiciel de recrutement l'extrait, et les mots de
 * l'annonce présents ou absents. Calcul local, sans IA. C'est une estimation : chaque logiciel a ses propres règles.
 * Rien n'est ajouté à votre CV ; un mot absent n'est à ajouter que s'il est vrai pour vous.
 */
import { requiredSkills } from '../matching/heuristics.js';
import { detectSkills, skillById } from '../profile/taxonomy.js';
import { isGarbled, norm, stripAccents } from '../util/text.js';
import { roleOf } from './letter.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Forme écrite d'un mot de la taxonomie dans un texte (« Community management »), ou null. */
export function writtenForm(text, id) {
  const src = String(text ?? '').normalize('NFC');
  const flat = stripAccents(src).toLowerCase();
  if (flat.length !== src.length) return null;
  const hits = [];
  for (const a of skillById(id)?.aliases ?? []) {
    const m = new RegExp(`(^|[^a-z0-9])(${a.trim().split(/[\s'’-]+/).map(esc).join("[\\s'’-]+")}(?:s|x)?)(?=[^a-z0-9]|$)`).exec(flat);
    if (m) hits.push({ at: m.index + m[1].length, len: m[2].length, alias: a.trim() });
  }
  if (!hits.length) return null;
  const h = hits.sort((x, y) => y.len - x.len)[0];
  return { text: src.slice(h.at, h.at + h.len).replace(/\s+/g, ' '), aliases: hits.map((x) => x.alias) };
}

/** Lisibilité technique du fichier. */
export function readabilityChecks(text, analysis = {}) {
  const t = String(text ?? '');
  const flat = stripAccents(t).toLowerCase();
  const has = (re) => re.test(flat);
  const checks = [];
  const add = (ok, good, bad) => checks.push({ ok, text: ok ? good : bad });
  const enough = t.replace(/\s/g, '').length >= 300 && !isGarbled(t);
  add(enough, 'Le texte du CV se lit correctement', 'Très peu de texte lisible : le CV est peut-être une image. Exportez-le en PDF depuis Word ou Canva, avec du texte sélectionnable');
  if (!enough) return checks;
  add(/[\w.+-]+@[\w-]+\.[\w.]{2,}/.test(t), 'Votre adresse e-mail est trouvée', 'Aucune adresse e-mail trouvée dans le texte');
  add(/(?:\+33|0)\s?[1-9](?:[\s.-]?\d{2}){4}/.test(t), 'Votre téléphone est trouvé', 'Aucun numéro de téléphone trouvé dans le texte');
  const missing = [['expérience', /experience/], ['formation', /formation|diplome|etudes/], ['compétences', /competence|savoir[- ]faire/]].filter(([, re]) => !has(re)).map(([l]) => l);
  add(!missing.length, 'Les rubriques Expérience, Formation et Compétences sont reconnues', `Rubrique non reconnue : ${missing.join(', ')}. Un titre simple aide le logiciel`);
  add(/\b(19|20)\d{2}\b/.test(t), 'Vos dates sont lisibles', 'Aucune date trouvée : indiquez au moins les années');
  add(!/colonnes/i.test(analysis.layout ?? ''), 'La mise en page se lit dans l’ordre', 'Mise en page en colonnes : certains logiciels mélangent l’ordre du texte');
  add(!/(?:^|\s)(?:\p{L} ){5,}\p{L}(?=\s|$)/u.test(t), 'Les titres sont écrits normalement', 'Des titres ont des lettres espacées (« E X P ») : le logiciel ne les reconnaît pas');
  return checks;
}

/**
 * Mots de l'annonce face au CV.
 * `state` : exact (même mot) | autre (le CV le dit autrement) | profil (vrai pour vous, absent de CE CV) | absent.
 */
export function wordsReport({ offer, text, profile = null }) {
  const ad = `${offer.title}\n${(offer.skills ?? []).join('\n')}\n${offer.description ?? ''}`;
  const have = new Set(detectSkills(text));
  const mine = new Set([...(profile?.skills?.detected ?? []).map((s) => s.id), ...(profile?.skills?.confirmed_by_candidate ?? [])]);
  const out = [];
  for (const id of requiredSkills(offer)) {
    const inAd = writtenForm(ad, id);
    const inCv = have.has(id) ? writtenForm(text, id) : null;
    const word = inAd?.text ?? skillById(id).label;
    const same = inCv && inAd && inCv.aliases.some((a) => inAd.aliases.includes(a));
    out.push({ word, state: have.has(id) ? (same || !inCv || !inAd ? 'exact' : 'autre') : mine.has(id) ? 'profil' : 'absent', cv: inCv?.text ?? null });
  }
  // compétences listées par la source (France Travail) que la liste de métiers ne connaît pas
  const flat = ` ${norm(text)} `;
  for (const s of (offer.skills ?? []).map((x) => String(x?.libelle ?? x)).filter((x) => x.length <= 40 && !detectSkills(x).length).slice(0, 10)) out.push({ word: s, state: flat.includes(` ${norm(s)} `) ? 'exact' : 'absent', cv: null });
  const role = roleOf(offer.title);
  const tokens = norm(role).split(' ').filter((w) => w.length > 3);
  if (tokens.length) {
    const stem = (w) => w.replace(/(ees|ee|es|e|s)$/, '');
    const words = new Set(flat.split(' ').map(stem));
    out.unshift({ word: role, state: tokens.every((w) => words.has(stem(w))) ? 'exact' : 'absent', cv: null, title: true });
  }
  const found = out.filter((w) => ['exact', 'autre'].includes(w.state)).length;
  return { words: out, found, total: out.length };
}

/** Rapport complet pour un CV, et comparaison avec vos autres CV si une offre est donnée. */
export function atsReport({ resume, offer = null, profile = null, others = [] }) {
  const checks = readabilityChecks(resume.text, resume.a ?? {});
  if (!offer) return { checks, words: null, better: null };
  const words = wordsReport({ offer, text: resume.text, profile });
  const better = others.filter((o) => o.id !== resume.id).map((o) => ({ id: o.id, label: o.label, found: wordsReport({ offer, text: o.text, profile }).found })).filter((o) => o.found > words.found).sort((a, b) => b.found - a.found)[0] ?? null;
  return { checks, words, better };
}
