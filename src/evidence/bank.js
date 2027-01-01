/**
 * BANQUE DE PREUVES : tout ce qui peut appuyer une candidature, au même endroit, daté et sourcé.
 * Elle LIT l'existant (CV vérifiés, informations pour les lettres, portfolio) sans le modifier ni le remplacer ; on y ajoute ses propres preuves.
 * À la génération, 3 à 5 preuves sont choisies pour l'offre, avec la raison du choix.
 */
import path from 'node:path';
import { loadProfile } from '../profile/build.js';
import { loadLetterInfo } from '../documents/letter-info.js';
import { loadPortfolio } from '../profile/evidence.js';
import { detectSkills, skillById } from '../profile/taxonomy.js';
import { norm } from '../util/text.js';
import { ACTIVE_RESUME_SQL } from '../db/jobs.js';

export const KINDS = {
  realisation: 'Réalisation chiffrée',
  projet: 'Projet (avec lien)',
  anecdote: 'Anecdote courte',
  motivation: 'Motivation (type d’employeur, secteur)',
  preference: 'Préférence (lieu, télétravail, sujets)',
  disponibilite: 'Disponibilité',
};
/** Preuves qui peuvent figurer dans une lettre (les préférences et la disponibilité servent aux contrôles et à l'e-mail). */
const USABLE = ['realisation', 'projet', 'anecdote', 'motivation'];

export class EvidenceError extends Error {}

const stamp = () => new Date().toISOString();
const clean = (s, n = 600) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const safe = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const HAS_FIGURE = /\d/;

const rowOut = (r) => ({ ...r, detail: safe(r.detail, {}), tags: safe(r.tags, []), active: Boolean(r.active) });

export const listEvidence = (db, { all = false } = {}) => db.prepare(`SELECT * FROM evidence ${all ? '' : 'WHERE active = 1'} ORDER BY kind, COALESCE(date, '') DESC, id`).all().map(rowOut);
/** Compteurs des onglets de « Mon profil » : CV en service, réalisations utilisables. */
export const profileCounts = (db) => ({
  cvs: db.prepare(`SELECT COUNT(*) c FROM resumes WHERE ${ACTIVE_RESUME_SQL}`).get().c,
  reals: db.prepare("SELECT COUNT(*) c FROM evidence WHERE active = 1 AND kind IN ('realisation','projet','anecdote')").get().c,
});
export const getEvidence = (db, id) => { const r = db.prepare('SELECT * FROM evidence WHERE id = ?').get(id); return r ? rowOut(r) : null; };

function upsertImported(db, item) {
  const cur = db.prepare('SELECT id, text, active FROM evidence WHERE origin_key = ?').get(item.origin_key);
  const tags = JSON.stringify(detectSkills(item.text));
  if (!cur) {
    db.prepare('INSERT INTO evidence (kind, text, detail, source, date, tags, origin_key, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)')
      .run(item.kind, item.text, JSON.stringify(item.detail ?? {}), item.source, item.date ?? null, tags, item.origin_key, stamp(), stamp());
    return 'added';
  }
  if (cur.text !== item.text) {
    db.prepare('UPDATE evidence SET text = ?, detail = ?, source = ?, date = ?, tags = ?, updated_at = ? WHERE id = ?')
      .run(item.text, JSON.stringify(item.detail ?? {}), item.source, item.date ?? null, tags, stamp(), cur.id);
    return 'updated';
  }
  return 'same';
}

/** Éléments importables depuis l'existant (fonction pure sur les données lues). */
export function importableItems({ profile, info = {}, portfolio = [] }) {
  const out = [];
  for (const [i, e] of (profile?.experiences ?? []).entries()) {
    for (const [j, b] of (e.bullets ?? []).entries()) {
      const text = clean(typeof b === 'string' ? b : b.text);
      if (!text || !HAS_FIGURE.test(text)) continue; // une réalisation chiffrée : la ligne du CV contient un nombre
      out.push({
        kind: 'realisation', text, origin_key: `cv:${e.employer ?? ''}:${e.title ?? ''}:${b.id ?? `${i}-${j}`}`,
        source: `cv:${(b.evidence?.cv ?? []).join(', ') || 'CV'}`, date: String(e.end ?? e.start ?? '') || null,
        detail: { employer: e.employer ?? null, title: e.title ?? null, period: [e.start, e.end].filter(Boolean).join('–') || null },
      });
    }
  }
  for (const p of portfolio) {
    out.push({ kind: 'projet', text: clean(`${p.title}${p.description ? ` : ${p.description}` : ''}`), origin_key: `pf:${p.title}`, source: 'portfolio', date: p.year ? String(p.year) : null, detail: { url: p.url ?? null, employer: p.employer ?? null } });
  }
  const fromInfo = [
    ['highlights', 'realisation'], ['motivation', 'motivation'], ['availability', 'disponibilite'], ['mobility', 'preference'], ['avoid', 'preference'],
  ];
  for (const [key, kind] of fromInfo) {
    const v = clean(info[key]);
    if (!v) continue;
    const parts = key === 'highlights' ? v.split(/\s*[;\n]\s*/).filter(Boolean) : [v];
    parts.forEach((t, i) => out.push({ kind, text: key === 'avoid' ? `À ne pas évoquer : ${t}` : t, origin_key: `info:${key}:${i}`, source: 'informations-lettres', date: null, detail: key === 'avoid' ? { avoid: true } : {} }));
  }
  return out;
}

/** Met à jour la banque depuis les CV, les informations pour les lettres et le portfolio. Les saisies manuelles ne sont jamais touchées. */
export function syncEvidence(ctx) {
  const { db, config } = ctx;
  const profile = loadProfile(db);
  const info = config?.dataDir ? loadLetterInfo(config.dataDir) : {};
  const portfolio = config?.dataDir ? loadPortfolio(path.join(config.dataDir, 'portfolio.json')).items : [];
  const items = importableItems({ profile, info, portfolio });
  const stats = { added: 0, updated: 0, same: 0, retired: 0 };
  db.transaction(() => {
    for (const it of items) stats[upsertImported(db, it)] += 1;
    // un élément importé qui n'existe plus à la source est mis de côté (jamais effacé : il peut avoir servi dans une candidature)
    const keys = new Set(items.map((x) => x.origin_key));
    for (const r of db.prepare("SELECT id, origin_key FROM evidence WHERE origin_key IS NOT NULL AND active = 1").all()) {
      if (!keys.has(r.origin_key)) {
        db.prepare('UPDATE evidence SET active = 0, updated_at = ? WHERE id = ?').run(stamp(), r.id);
        stats.retired += 1;
      }
    }
  })();
  return stats;
}

/** Ajoute une preuve saisie à la main (datée, sourcée « saisie »). */
export function addEvidence(db, { kind, text, date = '', url = '', figure = '', note = '' }) {
  if (!KINDS[kind]) throw new EvidenceError('Type inconnu.');
  const t = clean(text);
  if (t.length < 8) throw new EvidenceError('Décrivez-la en une phrase (8 caractères au moins).');
  const d = clean(date, 10);
  if (d && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(d)) throw new EvidenceError('Date au format AAAA, AAAA-MM ou AAAA-MM-JJ.');
  const link = clean(url, 500);
  if (link && !/^https?:\/\//i.test(link)) throw new EvidenceError('Le lien doit commencer par http:// ou https://');
  const detail = { url: link || null, figure: clean(figure, 120) || null, note: clean(note, 300) || null };
  return Number(db.prepare('INSERT INTO evidence (kind, text, detail, source, date, tags, origin_key, active, created_at, updated_at) VALUES (?,?,?,?,?,?,NULL,1,?,?)')
    .run(kind, t, JSON.stringify(detail), 'saisie', d || null, JSON.stringify(detectSkills(t)), stamp(), stamp()).lastInsertRowid);
}

/** Retire une preuve : une saisie est supprimée ; un élément importé est seulement masqué (il reviendrait à la prochaine mise à jour sinon). */
export function removeEvidence(db, id) {
  const e = getEvidence(db, id);
  if (!e) throw new EvidenceError('Réalisation introuvable.');
  if (e.source === 'saisie') db.prepare('DELETE FROM evidence WHERE id = ?').run(id);
  else db.prepare('UPDATE evidence SET active = 0, updated_at = ? WHERE id = ?').run(stamp(), id);
}
export const restoreEvidence = (db, id) => db.prepare('UPDATE evidence SET active = 1, updated_at = ? WHERE id = ?').run(stamp(), id);

const words = (s) => norm(s).split(' ').filter((w) => w.length >= 5);

/**
 * Choisit 3 à 5 preuves pour une offre, d'après son analyse : compétences indispensables (fort), souhaitées, mots des missions,
 * présence d'un chiffre, ancienneté. Chaque preuve choisie porte sa raison, lisible.
 * @returns {{evidence:object, score:number, reason:string}[]}
 */
export function selectEvidence(db, analysis, { max = 5, min = 3 } = {}) {
  if (!analysis) return [];
  const must = new Set(detectSkills((analysis.mustHave ?? []).join('\n')));
  const nice = new Set(detectSkills((analysis.niceToHave ?? []).join('\n')));
  const missionWords = new Set(words([...(analysis.missions ?? []), ...(analysis.keywords ?? [])].join(' ')));
  const year = new Date().getFullYear();
  const scored = listEvidence(db).filter((e) => USABLE.includes(e.kind) && !e.detail?.avoid).map((e) => {
    const mustHit = e.tags.filter((t) => must.has(t));
    const niceHit = e.tags.filter((t) => nice.has(t) && !must.has(t));
    const missionHit = [...new Set(words(e.text).filter((w) => missionWords.has(w)))];
    const figure = HAS_FIGURE.test(e.text) || Boolean(e.detail?.figure);
    const recent = /^\d{4}/.test(e.date ?? '') && year - Number(String(e.date).slice(0, 4)) <= 5;
    const score = mustHit.length * 3 + niceHit.length * 2 + Math.min(missionHit.length, 3) + (figure ? 1 : 0) + (recent ? 0.5 : 0);
    const why = [];
    if (mustHit.length) why.push(`répond à l'indispensable : ${mustHit.map((t) => skillById(t)?.label ?? t).join(', ')}`);
    if (niceHit.length) why.push(`répond au souhaité : ${niceHit.map((t) => skillById(t)?.label ?? t).join(', ')}`);
    if (!mustHit.length && !niceHit.length && missionHit.length) why.push(`proche des missions (${missionHit.slice(0, 3).join(', ')})`);
    if (figure) why.push('chiffrée');
    return { evidence: e, score, reason: why.join(' · ') || 'réalisation la plus solide à défaut de lien direct' };
  }).sort((a, b) => b.score - a.score || String(b.evidence.date ?? '').localeCompare(String(a.evidence.date ?? '')));
  const strong = scored.filter((x) => x.score >= 2).slice(0, max);
  if (strong.length >= min) return strong;
  // complète jusqu'au minimum avec les meilleures restantes (raison affichée telle quelle : lien plus faible)
  return [...strong, ...scored.filter((x) => !strong.includes(x)).slice(0, min - strong.length)].slice(0, max);
}

/** Forme courte enregistrée avec la candidature : ce qui a été donné à la rédaction, et pourquoi. */
export const usedForm = (sel) => sel.map((x) => ({ id: x.evidence.id, kind: x.evidence.kind, text: x.evidence.text, source: x.evidence.source, date: x.evidence.date, reason: x.reason }));
