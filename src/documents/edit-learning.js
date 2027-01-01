import fs from 'node:fs';
import { letterFiles, saveStyle, addNote } from './letter-style.js';

/**
 * Apprentissage de VOS corrections de lettres : chaque modification est déjà enregistrée (historique des révisions).
 * On y cherche ce que vous retirez ou ajoutez de façon récurrente (dans au moins 2 candidatures différentes) et on vous
 * PROPOSE une règle. Rien n'est appliqué sans votre accord :
 *  - « Ne plus écrire « … » » → ajoutée à vos formules à éviter (contrôle automatique des lettres) ;
 *  - « Toujours mentionner « … » » → ajoutée à vos informations à réutiliser.
 */

const N = 4; // une formule = au moins 4 mots consécutifs
const MIN_APPS = 2;
const FIELDS = ['cover_letter', 'short_message'];

const tokens = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}'’ ]+/gu, ' ').split(/\s+/).filter(Boolean);
const grams = (tw) => {
  const out = [];
  for (let i = 0; i + N <= tw.length; i++) out.push(tw.slice(i, i + N).join(' '));
  return out;
};

/** Regroupe en formules les n-grammes candidats consécutifs d'un texte (« je me tiens à votre entière disposition »). */
function phrasesIn(text, candidates) {
  const tw = tokens(text);
  const out = [];
  let start = -1;
  for (let i = 0; i + N <= tw.length + 1; i++) {
    const hit = i + N <= tw.length && candidates.has(tw.slice(i, i + N).join(' '));
    if (hit && start < 0) start = i;
    if (!hit && start >= 0) {
      out.push(tw.slice(start, i - 1 + N).join(' '));
      start = -1;
    }
  }
  return out;
}

function readRules(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(letterFiles(dataDir).style, 'utf8'));
    return { avoid: Array.isArray(s.avoidPhrases) ? s.avoidPhrases : [], dismissed: Array.isArray(s.dismissedRules) ? s.dismissedRules : [] };
  } catch {
    return { avoid: [], dismissed: [] };
  }
}

/**
 * Règles proposées depuis vos corrections. Seules les modifications faites par vous (pas par l'agent) comptent.
 * @returns {{ key:string, type:'avoid'|'note', phrase:string, apps:number }[]}
 */
export function editSuggestions(db, dataDir, { max = 6 } = {}) {
  const rows = db.prepare(`SELECT application_id AS app, old_value AS o, new_value AS n FROM application_revisions
    WHERE field IN (${FIELDS.map(() => '?').join(',')}) AND actor != 'agent' AND old_value IS NOT NULL AND new_value IS NOT NULL ORDER BY id`).all(...FIELDS);
  const removed = new Map(); // n-gramme → applications
  const added = new Map();
  const samples = { removed: [], added: [] };
  const bump = (map, g, app) => (map.get(g) ?? map.set(g, new Set()).get(g)).add(app);
  for (const r of rows) {
    const o = new Set(grams(tokens(r.o)));
    const n = new Set(grams(tokens(r.n)));
    for (const g of o) if (!n.has(g)) bump(removed, g, r.app);
    for (const g of n) if (!o.has(g)) bump(added, g, r.app);
    samples.removed.push(r.o);
    samples.added.push(r.n);
  }
  const rules = dataDir ? readRules(dataDir) : { avoid: [], dismissed: [] };
  const known = new Set([...rules.avoid.map((x) => tokens(x).join(' ')), ...rules.dismissed]);
  const build = (map, type, texts) => {
    const cand = new Set([...map].filter(([, apps]) => apps.size >= MIN_APPS).map(([g]) => g));
    if (!cand.size) return [];
    const found = new Map();
    for (const t of texts) for (const p of phrasesIn(t, cand)) {
      const apps = Math.min(...grams(tokens(p)).map((g) => map.get(g)?.size ?? 0));
      if (!found.has(p) || found.get(p) < apps) found.set(p, apps);
    }
    // les formules incluses dans une plus longue sont regroupées
    const list = [...found].sort((a, b) => b[0].length - a[0].length).filter(([p], i, arr) => !arr.slice(0, i).some(([q]) => q.includes(p)));
    return list.map(([phrase, apps]) => ({ key: `${type}:${phrase}`, type, phrase, apps })).filter((s) => !known.has(s.key) && !known.has(s.phrase));
  };
  return [...build(removed, 'avoid', samples.removed), ...build(added, 'note', samples.added)].sort((a, b) => b.apps - a.apps).slice(0, max);
}

/** Votre décision sur une règle proposée : acceptée (appliquée) ou ignorée (plus jamais proposée). */
export function decideEditRule(db, dataDir, key, accept) {
  const s = editSuggestions(db, dataDir, { max: 100 }).find((x) => x.key === key);
  if (!s) throw new Error('Règle introuvable (déjà traitée ?)');
  const rules = readRules(dataDir);
  if (!accept) {
    saveStyle(dataDir, { dismissedRules: [...rules.dismissed, s.key] });
    return { applied: false, rule: s };
  }
  if (s.type === 'avoid') saveStyle(dataDir, { avoidPhrases: [...rules.avoid, s.phrase] });
  else addNote(dataDir, s.phrase);
  saveStyle(dataDir, { dismissedRules: [...readRules(dataDir).dismissed, s.key] });
  return { applied: true, rule: s };
}

/** Retire une de vos formules à éviter. */
export function removeAvoidPhrase(dataDir, phrase) {
  const rules = readRules(dataDir);
  saveStyle(dataDir, { avoidPhrases: rules.avoid.filter((x) => x !== phrase) });
}
