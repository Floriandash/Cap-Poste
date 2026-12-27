import { norm } from '../util/text.js';
import { detectSkills, skillById } from './taxonomy.js';

/**
 * Saisie manuelle du profil (page Profil) : ce que VOUS écrivez. Gardé dans son propre fichier (data/profile-manual.json),
 * jamais dans les CV d'origine. Fusionné à la lecture, comme l'import LinkedIn : rien d'inventé, chaque ajout porte « Saisie manuelle ».
 */
const MANUAL = { status: 'verified', source: 'manual' };
export const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const EMPTY = () => ({ identity: {}, headline: '', experiences: [], education: [], skills: [], hidden: { experiences: [], education: [], skills: [] } });
export function loadManual(db) {
  const row = db.prepare('SELECT data FROM profile_manual WHERE id = 1').get();
  if (!row) return EMPTY();
  try {
    const raw = JSON.parse(row.data);
    return {
      identity: raw.identity ?? {},
      headline: clean(raw.headline),
      experiences: Array.isArray(raw.experiences) ? raw.experiences : [],
      education: Array.isArray(raw.education) ? raw.education : [],
      skills: Array.isArray(raw.skills) ? raw.skills : [],
      hidden: { experiences: [], education: [], skills: [], ...(raw.hidden ?? {}) },
      hiddenLabels: raw.hiddenLabels ?? {},
    };
  } catch {
    return EMPTY();
  }
}

function saveManual(db, data) {
  db.prepare('INSERT INTO profile_manual (id, data, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').run(JSON.stringify(data), new Date().toISOString());
}

export const IDENTITY_FIELDS = [['full_name', 'Nom complet'], ['email', 'E-mail'], ['phone', 'Téléphone'], ['city', 'Ville']];

export function setIdentity(db, patch) {
  const cur = loadManual(db);
  const identity = { ...cur.identity, ...Object.fromEntries(IDENTITY_FIELDS.filter(([k]) => k in patch).map(([k]) => [k, clean(patch[k], 200)])) };
  saveManual(db, { ...cur, identity });
}

export function setHeadline(db, headline) {
  saveManual(db, { ...loadManual(db), headline: clean(headline, 200) });
}

/** Ajoute un élément (experience | education | skill) ; retourne false si les champs requis manquent. */
export function addItem(db, kind, body) {
  const cur = loadManual(db);
  if (kind === 'experience') {
    const title = clean(body.title, 150), employer = clean(body.employer, 150);
    if (!title || !employer) return false;
    const bullets = clean(body.bullets, 2000).split(/\s*;\s*|\n/).map((b) => clean(b, 300)).filter(Boolean);
    cur.experiences.push({ title, employer, start: clean(body.start, 20) || null, end: clean(body.end, 20) || null, bullets });
  } else if (kind === 'education') {
    const degree = clean(body.degree, 200);
    if (!degree) return false;
    cur.education.push({ degree, school: clean(body.school, 200) || null, start: clean(body.start, 20) || null, end: clean(body.end, 20) || null });
  } else if (kind === 'skill') {
    const label = clean(body.label, 80);
    if (!label) return false;
    cur.skills.push(label);
  } else return false;
  saveManual(db, cur);
  return true;
}

export function removeItem(db, kind, index) {
  const cur = loadManual(db);
  const key = { experience: 'experiences', education: 'education', skill: 'skills' }[kind];
  if (!key || !(index >= 0 && index < cur[key].length)) return false;
  cur[key].splice(index, 1);
  saveManual(db, cur);
  return true;
}

/** Masque un élément issu du CV (ou de LinkedIn, s'il est aussi dans le CV) : clé fournie par la page. LinkedIn se supprime dans LinkedIn. */
export function hideItem(db, kind, key, label = '') {
  const cur = loadManual(db);
  if (!['experiences', 'education', 'skills'].includes(kind) || !key) return false;
  if (!cur.hidden[kind].includes(key)) cur.hidden[kind].push(String(key).slice(0, 300));
  cur.hiddenLabels = { ...(cur.hiddenLabels ?? {}), [`${kind}:${key}`]: clean(label, 200) };
  saveManual(db, cur);
  return true;
}
export function unhideItem(db, kind, key) {
  const cur = loadManual(db);
  cur.hidden[kind] = (cur.hidden[kind] ?? []).filter((k) => k !== key);
  delete cur.hiddenLabels?.[`${kind}:${key}`];
  saveManual(db, cur);
  return true;
}

/** Fusion dans le profil (sans toucher aux éléments issus des CV). */
export function mergeManual(profile, m) {
  if (!m) return profile;
  const p = structuredClone(profile);
  for (const [k] of IDENTITY_FIELDS) if (m.identity[k]) p.identity[k] = m.identity[k];
  if (m.headline) p.headline = m.headline;
  m.experiences.forEach((e, i) => p.experiences.push({ id: `man-exp${i + 1}`, employer: e.employer, title: e.title, location: null, start: e.start, end: e.end, bullets: e.bullets.map((t, j) => ({ id: `man-exp${i + 1}-b${j + 1}`, text: t, evidence: { ...MANUAL } })), skills: [], evidence: { ...MANUAL } }));
  m.education.forEach((d, i) => p.education.push({ id: `man-edu${i + 1}`, degree: d.degree, start: d.start, end: d.end, details: d.school ?? '', evidence: { ...MANUAL } }));
  const have = new Set(p.skills.detected.map((s) => s.id));
  for (const name of m.skills) {
    const ids = detectSkills(name);
    for (const id of ids) {
      if (have.has(id)) continue;
      const t = skillById(id);
      if (!t) continue;
      have.add(id);
      p.skills.detected.push({ id, label: t.label, kind: t.kind, status: 'verified', evidence: [{ cv: 'Saisie manuelle', snippet: name }], snippet: name, portfolio: [] });
    }
    if (!ids.length && !p.skills.detected.some((s) => norm(s.label) === norm(name))) p.skills.detected.push({ id: `man-${norm(name).replace(/\s+/g, '-')}`, label: name, kind: 'manual', status: 'verified', evidence: [{ cv: 'Saisie manuelle', snippet: name }], snippet: name, portfolio: [] });
  }
  p.manual = { counts: { experiences: m.experiences.length, education: m.education.length, skills: m.skills.length } };
  return p;
}
