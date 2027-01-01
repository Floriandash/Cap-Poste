import { stemmed, targetPhrases } from './relevance.js';

/**
 * ASSOCIATION CV ↔ MÉTIER : plus le texte d'un CV contient les intitulés et mots-clés d'un métier recherché, plus ce CV « parle » de ce
 * métier (CV communication ↔ métier communication, CV business ↔ business developer…). Une association choisie par l'utilisateur
 * (`analysis.targets`, fichier data/cv/resumes.json) l'emporte sur le calcul.
 */
export function resumeAffinity(text, target) {
  const body = stemmed(text);
  const titles = new Set(targetPhrases({ titles: target.titles }));
  const all = targetPhrases(target);
  if (!all.length) return 0;
  let got = 0;
  let total = 0;
  for (const p of all) {
    const w = titles.has(p) ? 2 : 1;
    total += w;
    const count = body.split(` ${p} `).length - 1;
    if (count > 0) got += w * Math.min(1, 0.5 + 0.25 * count); // 1 occurrence = 0,75 ; 2 et plus = 1
  }
  return got / total;
}

/** Affinité du CV avec chaque métier, du plus proche au plus lointain. @returns {{id,label,affinity,manual}[]} */
export function resumeTargets(resume, search) {
  const manual = new Set(resume.analysis?.targets ?? []);
  return (search?.targets ?? [])
    .map((t) => ({ id: t.id, label: t.label ?? t.id, affinity: manual.size ? (manual.has(t.id) ? 1 : 0) : resumeAffinity(resume.text ?? '', t), manual: manual.has(t.id) }))
    .sort((a, b) => b.affinity - a.affinity);
}

/** Bonus de sélection d'un CV pour une offre rattachée à un métier : le CV le plus proche de CE métier est favorisé. */
export function targetBonus(resume, offerTargetId, search, maxAffinity) {
  if (!offerTargetId) return { bonus: 0, why: '' };
  const t = resumeTargets(resume, search).find((x) => x.id === offerTargetId);
  if (!t || t.affinity <= 0) return { bonus: -10, why: '' };
  const rel = maxAffinity > 0 ? t.affinity / maxAffinity : 0;
  return { bonus: Math.round(60 * rel) + (t.manual ? 40 : 0), why: t.manual ? ` · CV que vous avez associé au métier « ${t.label} »` : ` · CV proche du métier « ${t.label} » (${Math.round(t.affinity * 100)} %)` };
}
