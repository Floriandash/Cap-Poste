import fs from 'node:fs';
import path from 'node:path';

/**
 * Informations utiles aux lettres, renseignées par le candidat (data/letter-info.json, privé) : ville d'envoi, disponibilité, préavis,
 * mobilité, points à mettre en avant, sujets à ne jamais évoquer… Ce sont des DÉCLARATIONS du candidat : le garde-fou anti-invention
 * les reconnaît comme sources, et l'agent ne les utilise que si elles servent l'offre.
 */
export const GENDERS = [['', 'Non précisé (forme masculine par défaut)'], ['féminin', 'Féminin (chargée de communication…)'], ['masculin', 'Masculin (chargé de communication…)']];
export const INFO_FIELDS = [
  ['gender', 'Genre (pour accorder le poste et la lettre)', ''],
  ['city', 'Ville (pour la date de la lettre)', 'Paris'],
  ['availability', 'Disponibilité', 'Immédiate / dans 1 mois / après un préavis de…'],
  ['mobility', 'Mobilité, télétravail, déplacements', 'Île-de-France ; télétravail possible 2 jours par semaine'],
  ['salary', 'Prétentions salariales (facultatif, jamais ajoutées sans votre accord)', ''],
  ['highlights', 'Points forts ou réalisations à mettre en avant', 'Ex. : animation de la communication interne d’un groupe de 800 personnes'],
  ['motivation', 'Ce qui vous attire dans ce type de poste', ''],
  ['avoid', 'À ne jamais évoquer', 'Ex. : mon ancien employeur'],
];
const KEYS = INFO_FIELDS.map(([k]) => k);
const file = (dir) => path.join(dir, 'letter-info.json');

function readRaw(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(file(dataDir), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

export function loadLetterInfo(dataDir) {
  const raw = readRaw(dataDir);
  return Object.fromEntries(KEYS.map((k) => [k, String(raw[k] ?? '').trim().slice(0, 600)]));
}

export function saveLetterInfo(dataDir, patch) {
  const raw = readRaw(dataDir);
  const cur = loadLetterInfo(dataDir);
  const next = { ...raw, ...cur, ...Object.fromEntries(KEYS.filter((k) => k in patch).map((k) => [k, String(patch[k] ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)])) };
  if (!['masculin', 'féminin', ''].includes(next.gender)) next.gender = cur.gender;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file(dataDir), JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/**
 * Suggestions d'informations lues dans un MODÈLE importé (par l'IA) : rien n'est enregistré sans votre accord.
 * Un champ déjà renseigné n'est remplacé qu'après un accord explicite.
 */
export function loadSuggestions(dataDir) {
  return Array.isArray(readRaw(dataDir).suggestions) ? readRaw(dataDir).suggestions : [];
}
export function addSuggestions(dataDir, items) {
  const raw = readRaw(dataDir);
  const have = new Set((raw.suggestions ?? []).map((s) => `${s.field}=${s.value}`));
  const add = items.filter((s) => KEYS.includes(s.field) && s.field !== 'avoid' && String(s.value ?? '').trim() && !have.has(`${s.field}=${s.value}`))
    .map((s) => ({ field: s.field, value: String(s.value).trim().slice(0, 300), source: String(s.source ?? '').slice(0, 80) }));
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file(dataDir), JSON.stringify({ ...raw, suggestions: [...(raw.suggestions ?? []), ...add] }, null, 2), { mode: 0o600 });
  return add.length;
}
/** Accepte (enregistre) ou refuse une suggestion ; elle disparaît dans les deux cas. */
export function decideSuggestion(dataDir, index, accept) {
  const raw = readRaw(dataDir);
  const list = raw.suggestions ?? [];
  const s = list[index];
  if (!s) throw new Error('Suggestion introuvable');
  const next = { ...raw, suggestions: list.filter((_, k) => k !== index) };
  fs.writeFileSync(file(dataDir), JSON.stringify(next, null, 2), { mode: 0o600 });
  if (accept) saveLetterInfo(dataDir, { [s.field]: s.value });
  return s;
}

/** Lignes « déclarées » dérivées de ces informations (sans la ville, qui ne sert que pour la date). */
export function infoNotes(info) {
  const out = [];
  if (info.gender) out.push(`Genre du candidat : ${info.gender} (accorde les adjectifs et le titre du poste en conséquence)`);
  if (info.availability) out.push(`Disponibilité : ${info.availability}`);
  if (info.mobility) out.push(`Mobilité : ${info.mobility}`);
  if (info.highlights) out.push(`Point fort à mettre en avant : ${info.highlights}`);
  if (info.motivation) out.push(`Ce qui m'attire dans ce type de poste : ${info.motivation}`);
  if (info.salary) out.push(`Prétentions salariales (à ne citer que si l'annonce les demande) : ${info.salary}`);
  return out;
}
export const avoidOf = (info) => info.avoid || '';

/** Ville d'envoi : celle que vous avez indiquée, sinon celle du CV, sinon celle de votre recherche. */
export function senderCity(ctx, profile) {
  return loadLetterInfo(ctx.config.dataDir).city || profile?.identity?.city || ctx.config.search?.location?.home || '';
}

/** Genre pour accorder la lettre : votre choix, sinon celui détecté dans le CV, sinon masculin (par défaut, sans question). */
export const effectiveGender = (g, profile = null) => {
  if (g === 'féminin' || g === 'masculin') return g;
  const d = profile?.identity?.gender;
  return d === 'féminin' || d === 'masculin' ? d : 'masculin';
};
export const genderOf = (ctx, profile = null) => effectiveGender(loadLetterInfo(ctx.config.dataDir).gender, profile);
