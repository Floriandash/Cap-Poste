import { detectSkills, skillById } from '../profile/taxonomy.js';

/**
 * Profil d'UN métier : mêmes données que le profil global (expériences, formation…), mais les COMPÉTENCES ne viennent que
 * des CV associés à ce métier. Sans cela, une offre « chargé de communication » était notée contre un profil construit surtout
 * à partir d'un autre parcours et tombait sous le seuil « à traiter ».
 */
export function profileForTarget(profile, texts) {
  const clean = texts.filter(Boolean);
  if (!clean.length) return null;
  const ids = [...new Set(detectSkills(clean.join('\n')))];
  return {
    ...profile,
    skills: {
      ...profile.skills,
      detected: ids.map((id) => ({ id, label: skillById(id).label, kind: skillById(id).kind })),
      confirmed_by_candidate: [],
    },
  };
}

/** Un profil par métier qui a au moins un CV associé ({ [targetId]: profil }). Les autres métiers gardent le profil global. */
export function targetProfilesOf(profile, resumes, targets) {
  const map = {};
  for (const t of targets ?? []) {
    const texts = resumes.filter((r) => (r.analysis?.targets ?? []).includes(t.id)).map((r) => r.text);
    const p = profileForTarget(profile, texts);
    if (p) map[t.id] = p;
  }
  return map;
}
