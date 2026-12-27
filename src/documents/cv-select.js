import { z } from 'zod';
import { requiredSkills } from '../matching/heuristics.js';
import { safeJson } from '../db/jobs.js';
import { domainOf } from '../matching/domain.js';
import { matchingTargets } from '../matching/relevance.js';
import { resumeTargets, targetBonus } from '../matching/cv-affinity.js';
import { canUse } from '../llm/util.js';

const Pick = z.object({ resume_label: z.string(), reason: z.string() });

/**
 * Choisit le CV le plus pertinent pour une offre.
 *  - contenus identiques (cas de variantes de mise en page) : on tranche sur le canal de candidature
 *    → portail / job board : version lisible par les ATS ; envoi direct à une personne : version visuelle ;
 *  - contenus différents : recouvrement des compétences demandées (+ avis de l'IA si disponible).
 */
export async function selectResume({ resumes, offer, llm, search = null, useAi = false }) {
  if (!resumes.length) return null;
  const items = resumes.map((r) => ({ ...r, analysis: typeof r.analysis === 'string' ? safeJson(r.analysis, {}) : r.analysis ?? {} }));
  if (items.length === 1) return { resume: items[0], reason: 'Votre seul CV importé.' };
  const req = requiredSkills(offer);
  const channel = offer.contact_email || offer.contactEmail ? 'email' : 'portail';
  const domain = domainOf(offer);
  // métier recherché auquel l'offre se rattache → on favorise le CV le plus proche de CE métier
  const offerTarget = search ? matchingTargets(offer, search)[0]?.id ?? null : null;
  const maxAff = offerTarget ? Math.max(0, ...items.map((r) => resumeTargets(r, search).find((x) => x.id === offerTarget)?.affinity ?? 0)) : 0;
  const scored = items.map((r) => {
    // compétences que vous avez refusées pour ce CV ne comptent pas dans son choix
    const refused = new Set(r.analysis.review?.skills_refused ?? []);
    const have = new Set((r.analysis.skills ?? []).filter((x) => !refused.has(x)));
    const overlap = req.length ? req.filter((id) => have.has(id)).length / req.length : 0;
    let s = overlap * 100;
    let why = `${Math.round(overlap * 100)} % des compétences demandées présentes`;
    // orientation du CV : CV « business » pour un poste commercial, CV « communication » pour un poste de communication
    const orient = r.analysis.orientation;
    if (domain === 'business' && orient === 'business') (s += 40), (why += ' · CV orienté développement commercial');
    else if (domain === 'business' && orient === 'communication') s -= 10;
    else if (domain === 'communication' && orient === 'communication') (s += 25), (why += ' · CV orienté communication');
    else if (domain === 'communication' && orient === 'business') s -= 25;
    const tb = targetBonus(r, offerTarget, search, maxAff);
    s += tb.bonus;
    why += tb.why;
    if (channel === 'portail' && r.analysis.ats_friendly) (s += 15), (why += ' · version lisible par les ATS (dépôt sur portail / job board)');
    if (channel === 'email' && !r.analysis.ats_friendly) (s += 5), (why += ' · version visuelle (envoi direct à un recruteur)');
    return { r, s, why };
  });
  scored.sort((a, b) => b.s - a.s || a.r.id - b.r.id);
  const contentDiffers = new Set(items.map((r) => JSON.stringify([...(r.analysis.skills ?? [])].sort()))).size > 1;
  // l'avis de l'IA sur le CV est FACULTATIF (useAi) : la règle ci-dessus suffit et économise un appel par offre
  if (useAi && canUse(llm, 'cv') && contentDiffers) {
    try {
      const pick = await llm.json({
        system: "Tu choisis, parmi plusieurs CV d'un même candidat, le plus pertinent pour une offre. Réponds avec le libellé exact d'un CV de la liste et une raison d'une phrase fondée sur leur contenu.",
        content: `Offre : ${offer.title} — ${offer.company}\n${(offer.description ?? '').slice(0, 3000)}\n\nCV disponibles :\n${items.map((r) => `- ${r.label} : compétences repérées = ${(r.analysis.skills ?? []).join(', ')} ; ${r.analysis.layout}`).join('\n')}`,
        schema: Pick,
        task: 'cv',
      });
      const found = items.find((r) => r.label === pick.resume_label);
      if (found) return { resume: found, reason: pick.reason, by: 'ai' };
    } catch {
      /* repli sur la règle déterministe */
    }
  }
  return { resume: scored[0].r, reason: scored[0].why, by: 'rules' };
}
