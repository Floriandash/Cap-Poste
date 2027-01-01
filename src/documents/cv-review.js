import { resumeTargets } from '../matching/cv-affinity.js';
import { setResumeTargets, resumeRows } from './library.js';
import { now } from '../db/index.js';
import { loadProfile } from '../profile/build.js';

/**
 * FICHE PAR CV : ce que le programme a lu dans CE document, ce qu'il suggère, et ce que vous validez.
 *  - le PDF original n'est JAMAIS modifié ; rien n'est remplacé automatiquement ;
 *  - chaque suggestion se valide (accepter / modifier / refuser) et la décision est gardée dans `analysis.review` du CV ;
 *  - les données affichées ne proviennent que des passages qui citent CE CV (pas de mélange entre CV).
 */

const row = (ctx, id) => resumeRows(ctx).find((r) => r.id === Number(id)) ?? null;

/** Intitulé retenu pour ce CV : votre validation ou votre modification, sinon l'intitulé lu dans le document. */
export function effectiveHeadline(analysis = {}) {
  const h = analysis.review?.headline;
  if (h && (h.status === 'accepted' || h.status === 'modified')) return h.value;
  if (h?.status === 'refused') return null;
  return analysis.headline ?? null;
}

/** Ce que ce CV apporte, uniquement d'après son propre texte (profil filtré sur ce CV). */
export function cvFacts(profile, label) {
  if (!profile) return { experiences: [], education: [], warnings: [] };
  const cites = (ev) => (ev?.cv ?? []).includes(label);
  return {
    experiences: profile.experiences.filter((e) => cites(e.evidence)).map((e) => ({ title: e.title, employer: e.employer, start: e.start, end: e.end })),
    education: profile.education.filter((d) => cites(d.evidence)).map((d) => ({ degree: d.degree, start: d.start, end: d.end })),
    warnings: (profile.meta?.warnings ?? []).filter((w) => String(w).includes(label)),
  };
}

/** Suggestions locales (aucun appel IA) : métiers voisins de ce CV et intitulé lu. */
export function suggestionsFor(ctx, resume, profile = null) {
  const a = resume.a ?? {};
  const review = a.review ?? {};
  const assoc = new Set(a.targets ?? []);
  const refused = new Set(review.metiers_refused ?? []);
  const metiers = resumeTargets({ ...resume, analysis: a, text: resume.text ?? '' }, ctx.config.search)
    .filter((t) => !assoc.has(t.id) && !refused.has(t.id) && t.affinity > 0.2)
    .slice(0, 3)
    .map((t) => ({ kind: 'metier', id: t.id, label: t.label, affinity: Math.round(t.affinity * 100) }));
  const headline = a.headline && !review.headline ? { kind: 'headline', value: a.headline } : null;
  const verified = new Set(review.verified ?? []);
  const warnings = cvFacts(profile, resume.label).warnings.filter((w) => !verified.has(w));
  return { metiers, headline, warnings };
}

/**
 * Applique UNE décision de l'utilisateur. Actions :
 *  metier:accept | metier:refuse | headline:accept | headline:modify (value) | headline:refuse
 *  skill:refuse | skill:restore (value = compétence) | warning:verify (value = texte) | metier:remove (value = id)
 */
export function applyReview(ctx, resumeId, { action, value = '' }) {
  const r = row(ctx, resumeId);
  if (!r) throw new Error('CV introuvable');
  const a = r.a;
  const review = { ...(a.review ?? {}) };
  const [kind, verb] = String(action).split(':');
  if (kind === 'metier') {
    const id = String(value);
    if (!(ctx.config.search.targets ?? []).some((t) => t.id === id)) throw new Error('Métier inconnu');
    if (verb === 'accept') {
      const cur = new Set(a.targets ?? []);
      cur.add(id);
      setResumeTargets(ctx, r.label, [...cur]);
    } else if (verb === 'remove') {
      setResumeTargets(ctx, r.label, (a.targets ?? []).filter((x) => x !== id));
    } else if (verb === 'refuse') review.metiers_refused = [...new Set([...(review.metiers_refused ?? []), id])];
    else throw new Error('Action inconnue');
  } else if (kind === 'headline') {
    if (verb === 'accept') review.headline = { status: 'accepted', value: a.headline ?? '', at: now() };
    else if (verb === 'modify') {
      const v = String(value).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!v) throw new Error('L’intitulé ne peut pas être vide');
      review.headline = { status: 'modified', value: v, at: now() };
    } else if (verb === 'refuse') review.headline = { status: 'refused', at: now() };
    else throw new Error('Action inconnue');
  } else if (kind === 'skill') {
    const id = String(value);
    const cur = new Set(review.skills_refused ?? []);
    if (verb === 'refuse') cur.add(id);
    else if (verb === 'restore') cur.delete(id);
    else throw new Error('Action inconnue');
    review.skills_refused = [...cur];
  } else if (kind === 'warning' && verb === 'verify') {
    review.verified = [...new Set([...(review.verified ?? []), String(value)])];
  } else throw new Error('Action inconnue');
  // le document d'origine et les autres champs restent intacts : seule la fiche (review) change
  const fresh = ctx.db.prepare('SELECT analysis FROM resumes WHERE id = ?').get(r.id);
  const current = JSON.parse(fresh.analysis || '{}');
  ctx.db.prepare('UPDATE resumes SET analysis = ? WHERE id = ?').run(JSON.stringify({ ...current, review }), r.id);
  ctx.logger?.log({ source: 'cv', offer: r.label, action: 'cv.review', result: `${action}${value ? ` (${String(value).slice(0, 40)})` : ''}` });
  return { ok: true };
}

export { loadProfile };
