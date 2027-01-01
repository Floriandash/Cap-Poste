import fs from 'node:fs';
import path from 'node:path';
import { norm, isGarbled } from '../util/text.js';
import { loadLetterInfo, infoNotes, avoidOf } from './letter-info.js';
import { repairContactSymbols } from '../util/symbols.js';

/**
 * Personnalisation de la lettre de motivation par le candidat :
 *  - un MODÈLE (data/letter-template.txt) : sa structure et ses formulations, avec des {{variables}} remplacées pour chaque offre ;
 *  - des INFORMATIONS À RÉUTILISER (data/letter-notes.txt, une par ligne) : motivations, qualités, faits qu'il déclare lui-même ;
 *  - un TON et un interrupteur (data/letter-style.json).
 * Tout ce que le candidat écrit ici est une déclaration de sa part : le garde-fou anti-invention le traite comme une source
 * (au même titre que les CV). Rien d'autre ne peut apparaître dans la lettre que le profil, l'offre et ces déclarations.
 */

export const TONES = {
  sobre: 'sobre et direct (par défaut)',
  chaleureux: 'chaleureux et humain, sans exagération',
  professionnel: 'professionnel et structuré',
};

/** Variables simples (valeurs tirées de l'offre et du profil) et blocs (passages construits à partir des faits vérifiés). */
export const VARIABLES = [
  ['poste', 'intitulé du poste, sans « H/F »'],
  ['entreprise', 'nom de l’entreprise (« votre structure » si inconnue)'],
  ['lieu', 'lieu du poste'],
  ['contrat', 'type de contrat'],
  ['prenom', 'votre prénom'],
  ['nom', 'votre nom'],
  ['nom_complet', 'prénom et nom'],
  ['date', 'date du jour'],
];
export const BLOCKS = [
  ['accroche_offre', 'phrase reliant l’annonce à vos sujets déjà traités (faits vérifiés)'],
  ['experience_pertinente', 'vos 1 à 2 expériences les plus proches du poste (faits vérifiés)'],
  ['outils', 'les outils de l’annonce que vous utilisez réellement'],
];

export const STARTER_TEMPLATE = `# Votre modèle de lettre. Les lignes qui commencent par « # » sont ignorées.
# Écrivez avec VOS mots : l'agent garde votre structure et vos formulations, et les adapte à chaque offre.
# Variables : {{poste}} {{entreprise}} {{lieu}} {{contrat}} {{prenom}} {{nom}} {{nom_complet}} {{date}}
# Blocs construits à partir de vos CV (sans IA) : {{accroche_offre}} {{experience_pertinente}} {{outils}}
# Avec Claude, les passages génériques sont réécrits pour l'offre, sans jamais ajouter de fait absent de vos CV,
# de l'annonce ou de vos informations déclarées.

Madame, Monsieur,

Je vous écris au sujet du poste de {{poste}} chez {{entreprise}}.

{{accroche_offre}}

{{experience_pertinente}}

{{outils}} Je serais heureux d'en discuter avec vous.

Cordialement,
{{nom_complet}}
`;

const files = (dir) => ({ template: path.join(dir, 'letter-template.txt'), notes: path.join(dir, 'letter-notes.txt'), style: path.join(dir, 'letter-style.json') });
const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const stripComments = (t) => String(t).split('\n').filter((l) => !/^\s*#(\s|$)/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();

export function letterFiles(dataDir) {
  return files(dataDir);
}

export function loadLetterStyle(dataDir) {
  const f = files(dataDir);
  let style = {};
  try {
    style = JSON.parse(readText(f.style) || '{}');
  } catch {
    style = {};
  }
  let template = repairContactSymbols(stripComments(readText(f.template)));
  const invalidTemplate = isGarbled(template); // fichier binaire (ex. .docx copié tel quel) : ignoré, jamais envoyé à l'IA ni écrit dans une lettre
  if (invalidTemplate) template = '';
  const notes = readText(f.notes).split('\n').map((l) => l.trim()).filter((l) => l && !/^#(\s|$)/.test(l));
  notes.push(...infoNotes(loadLetterInfo(dataDir))); // informations utiles saisies dans le tableau de bord (disponibilité, mobilité…)
  const tone = TONES[style.tone] ? style.tone : 'sobre';
  const enabled = style.enabled !== false && template.length > 0;
  return { template, notes, tone, enabled, hasTemplate: template.length > 0, invalidTemplate, avoid: avoidOf(loadLetterInfo(dataDir)), gender: loadLetterInfo(dataDir).gender, avoidPhrases: Array.isArray(style.avoidPhrases) ? style.avoidPhrases.map(String).filter(Boolean) : [] };
}

const writePrivate = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
};

export function saveTemplate(dataDir, text) {
  if (isGarbled(text)) throw new Error('Texte illisible : le modèle n’a pas été enregistré (utilisez un fichier .docx, .pdf ou .txt)');
  writePrivate(files(dataDir).template, String(text).replace(/\r\n/g, '\n').trimEnd() + '\n');
}
export function ensureTemplateFile(dataDir) {
  const f = files(dataDir).template;
  if (!fs.existsSync(f)) writePrivate(f, STARTER_TEMPLATE);
  return f;
}
export function removeTemplate(dataDir) {
  fs.rmSync(files(dataDir).template, { force: true });
}
export function addNote(dataDir, note) {
  const f = files(dataDir).notes;
  const n = String(note).replace(/\s+/g, ' ').trim();
  if (!n) return false;
  const cur = readText(f);
  writePrivate(f, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${n}\n`);
  return true;
}
export function removeNote(dataDir, index) {
  const f = files(dataDir).notes;
  const lines = readText(f).split('\n');
  const idx = lines.map((l, i) => [l, i]).filter(([l]) => l.trim() && !/^#(\s|$)/.test(l.trim())).map(([, i]) => i);
  if (index < 0 || index >= idx.length) return false;
  lines.splice(idx[index], 1);
  writePrivate(f, lines.join('\n'));
  return true;
}
export function saveStyle(dataDir, patch) {
  const f = files(dataDir).style;
  let cur = {};
  try {
    cur = JSON.parse(readText(f) || '{}');
  } catch {
    cur = {};
  }
  writePrivate(f, JSON.stringify({ ...cur, ...patch }, null, 2));
}

/** Variables inconnues utilisées dans un modèle (pour avertir l'utilisateur). */
export function unknownPlaceholders(template) {
  const known = new Set([...VARIABLES, ...BLOCKS].map(([k]) => k));
  return [...new Set([...String(template).matchAll(/\{\{\s*([\w]+)\s*\}\}/g)].map((m) => m[1]))].filter((k) => !known.has(k));
}

export function renderTemplate(template, values) {
  return String(template).replace(/\{\{\s*([\w]+)\s*\}\}/g, (m, k) => (k in values ? values[k] : m));
}

export const hasGreeting = (t) => /^\s*(madame|monsieur|bonjour|chère|cher)\b/i.test(t);
export const hasClosing = (t) => /(cordialement|salutations|agréer|agreer|respectueusement|bien à vous|bien a vous)/i.test(String(t).slice(-260));

/** Ajoute la formule d'appel et de politesse seulement si le modèle de l'utilisateur n'en a pas. */
export function withEnvelope(body, fullName) {
  let t = String(body).trim();
  if (!hasGreeting(t)) t = `Madame, Monsieur,\n\n${t}`;
  if (!hasClosing(t)) t = `${t}\n\nCordialement,\n${fullName}`;
  return t;
}

/** Texte « déclaré » par le candidat (modèle + informations) : source reconnue par le garde-fou anti-invention. */
export function declaredText(style) {
  return style?.enabled || style?.notes?.length ? [style.template, ...(style.notes ?? [])].filter(Boolean).join('\n') : '';
}

/** Paragraphes d'un texte (séparés par des lignes vides), sans appels ni signature automatiques. */
export const paragraphsOf = (t) => String(t).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
export { norm };
