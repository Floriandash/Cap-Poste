import { norm } from '../util/text.js';

/**
 * Réconciliation du profil : une même expérience ou formation présente dans le CV, dans l'import LinkedIn et/ou en saisie
 * n'apparaît qu'UNE fois. On garde la version la plus complète ; à égalité : votre saisie, puis LinkedIn, puis le CV.
 * Rien n'est effacé dans les sources : seule la version affichée et utilisée est choisie. Les éléments masqués (vous les avez
 * retirés du profil) sont écartés partout.
 */
const STOP = new Set(['de', 'du', 'la', 'le', 'les', 'des', 'et', 'en', 'a', 'au', 'aux', 'sarl', 'sas', 'sa', 'ville', 'mairie', 'groupe', 'the', 'and', 'of']);
const RANK = { manual: 3, linkedin: 2, cv: 1 };

export const originOf = (item) => item?.evidence?.source ?? 'cv';
const tokens = (s) => new Set(norm(s ?? '').split(/[^a-z0-9]+/).filter((t) => t && !STOP.has(t)));

/** Deux libellés désignent la même chose : l'un contient l'autre, ou ils partagent l'essentiel de leurs mots. */
export function sameText(a, b) {
  const na = norm(a ?? ''), nb = norm(b ?? '');
  if (!na || !nb) return false;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  const ta = tokens(a), tb = tokens(b);
  if (!ta.size || !tb.size) return false;
  const common = [...ta].filter((t) => tb.has(t)).length;
  return common / Math.min(ta.size, tb.size) >= 0.6 && common >= 1;
}
const year = (v) => (v ? String(v).match(/\d{4}/)?.[0] ?? null : null);

export function sameExperience(a, b) {
  if (!sameText(a.employer, b.employer)) return false;
  return sameText(a.title, b.title) || (year(a.start) && year(a.start) === year(b.start)) || !a.title || !b.title;
}
export function sameEducation(a, b) {
  if (sameText(a.degree, b.degree)) return true;
  return sameText(a.school ?? a.details, b.school ?? b.details) && year(a.end) === year(b.end) && year(a.end) !== null;
}

const richness = (item) => (item.bullets ?? []).reduce((n, b) => n + 10 + String(b?.text ?? b).length, 0) + String(item.details ?? '').length;

/** Clés des éléments masqués (écrites par la page Profil, indépendantes de la source). */
export const keyOfExperience = (e) => `${norm(e.employer)}|${norm(e.title)}`;
export const keyOfEducation = (d) => norm(d.degree);
export const keyOfSkill = (s) => norm(s.label ?? s);

/** Garde une seule version par élément ; applique les masquages. Retourne le profil (copie). */
export function reconcileProfile(profile, hidden = {}) {
  const p = structuredClone(profile);
  const hid = (kind) => new Set(hidden[kind] ?? []);
  const hideExp = hid('experiences'), hideEdu = hid('education'), hideSkill = hid('skills');
  const exp = pickBest(p.experiences.filter((e) => !hideExp.has(keyOfExperience(e))), sameExperience);
  const edu = pickBest(p.education.filter((d) => !hideEdu.has(keyOfEducation(d))), sameEducation);
  p.experiences = exp.kept;
  p.education = edu.kept;
  // doublons écartés (une seule version affichée) : annoncés à l'import du CV ou de LinkedIn
  p.duplicates = { experiences: exp.dropped, education: edu.dropped };
  p.skills.detected = p.skills.detected.filter((s) => !hideSkill.has(keyOfSkill(s)));
  p.linkedin = p.linkedin ? { ...p.linkedin, added: { experiences: p.experiences.filter((e) => originOf(e) === 'linkedin').length, education: p.education.filter((d) => originOf(d) === 'linkedin').length } } : p.linkedin;
  return p;
}

function pickBest(items, same) {
  const order = items.map((it, i) => ({ it, i })).sort((x, y) => richness(y.it) - richness(x.it) || RANK[originOf(y.it)] - RANK[originOf(x.it)] || x.i - y.i);
  const kept = [];
  let dropped = 0;
  for (const { it, i } of order) if (!kept.some((k) => same(k.it, it))) kept.push({ it, i }); else dropped += 1;
  return { kept: kept.sort((x, y) => x.i - y.i).map((k) => k.it), dropped };
}
