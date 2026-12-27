import { z } from 'zod';
import { refusalCount } from './analytics.js';
import { detectSkills, skillById, TAXONOMY } from './profile/taxonomy.js';
import { requiredSkills } from './matching/heuristics.js';
import { loadProfile } from './profile/build.js';
import { safeJson } from './db/jobs.js';
import { now } from './db/index.js';
import { canUse } from './llm/util.js';

const sentences = (t) => String(t ?? '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const REASON_CUE = /(car |parce que|en raison|du fait|faute de|manque de|insuffisant|ne correspond|correspondait davantage|plus (exp[ée]riment|senior|junior|proche)|davantage|a retenu notre attention)/i;
const SKILL_CUE = /(recherch|ma[iî]trise|comp[ée]tence|exp[ée]rience (en|de|dans|sur)|besoin|profil|attendions|souhait)/i;

/**
 * Extraction DÉTERMINISTE depuis le texte d'un refus : on ne retient que ce qui est écrit ; sans indice, les champs restent vides
 * (« raison explicite si elle existe »). Rien n'est déduit ni inventé.
 */
export function extractRefusalInsight(text) {
  const ss = sentences(text);
  const reasonS = ss.find((s) => REASON_CUE.test(s) && !/^(bonjour|madame|monsieur)/i.test(s));
  const cue = ss.filter((s) => SKILL_CUE.test(s) || REASON_CUE.test(s));
  const skills = [...new Set(cue.flatMap((s) => detectSkills(s)))];
  let level = null;
  const yrs = cue.join(' ').match(/(\d{1,2})\s*(?:ans|années)/i);
  if (/plus exp[ée]riment|plus senior|profil senior|exp[ée]rience plus (importante|longue)/i.test(cue.join(' '))) level = 'profil plus expérimenté retenu';
  else if (/plus junior|moins exp[ée]riment/i.test(cue.join(' '))) level = 'profil plus junior retenu';
  else if (yrs) level = `${yrs[1]} ans d'expérience évoqués`;
  const pt = cue.join(' ').match(/(?:candidat(?:e)?s?|profil)\s+(?:dont|ayant|avec|plus|davantage)\s+([^.;]{8,120})/i);
  const reason = reasonS ? (reasonS.length > 220 ? reasonS.slice(0, 219) + '…' : reasonS) : null;
  return { reason, skills, experience_level: level, profile_type: pt ? pt[0].trim() : null, found: Boolean(reason || skills.length || level || pt) };
}

export function saveRefusalInsight(db, appId, data, source) {
  db.prepare(`INSERT INTO refusal_insights (application_id, reason, skills, experience_level, profile_type, source, created_at) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(application_id) DO UPDATE SET reason=excluded.reason, skills=excluded.skills, experience_level=excluded.experience_level, profile_type=excluded.profile_type, source=excluded.source`)
    .run(appId, data.reason ?? null, JSON.stringify(data.skills ?? []), data.experience_level ?? null, data.profile_type ?? null, source, now());
}

const idsOf = (list) => (list ?? []).map((x) => (TAXONOMY.find((t) => t.id === x || t.label.toLowerCase() === String(x).toLowerCase()) ?? {}).id).filter(Boolean);
export const normalizeSkillIds = idsOf;

/**
 * « Opportunités d'amélioration » : compétences récurrentes dans VOS offres ciblées ou citées dans des refus,
 * mais absentes, non confirmées ou peu représentées dans votre profil. Constat factuel : rien n'est jamais présenté comme acquis.
 */
export function buildOpportunities(ctx, { minCount = 3, minShare = 0.2 } = {}) {
  const { db } = ctx;
  const profile = loadProfile(db);
  if (!profile) return { targeted: 0, items: [], refusals: { total: 0, withReason: 0, levels: [] } };
  const rows = db.prepare("SELECT j.* FROM job_offers j WHERE j.score_breakdown IS NOT NULL").all();
  const targeted = rows.filter((r) => (safeJson(r.score_breakdown, {}).metier?.score ?? 0) >= 70);
  const demand = new Map();
  for (const r of targeted) {
    for (const id of requiredSkills({ title: r.title, description: r.description, skills: safeJson(r.skills, []) })) {
      const e = demand.get(id) ?? { count: 0, examples: [] };
      e.count++;
      if (e.examples.length < 3) e.examples.push(`${r.title} — ${r.company}`);
      demand.set(id, e);
    }
  }
  const ref = db.prepare('SELECT * FROM refusal_insights').all();
  const refSkills = new Map();
  for (const r of ref) for (const id of safeJson(r.skills, [])) refSkills.set(id, (refSkills.get(id) ?? 0) + 1);
  const have = new Set([...profile.skills.detected.map((s) => s.id), ...(profile.skills.confirmed_by_candidate ?? [])]);
  const unconfirmed = new Set((profile.skills.user_stated_unconfirmed ?? []).map((s) => s.id));
  const expCount = (id) => profile.experiences.filter((e) => (e.skills ?? []).includes(id)).length;
  const listed = (id) => [...(profile.skills.key ?? []), ...(profile.skills.tools ?? [])].some((x) => detectSkills(x).includes(id)); // citée dans « compétences clés / informatiques »
  const items = [];
  for (const id of new Set([...demand.keys(), ...refSkills.keys()])) {
    const d = demand.get(id) ?? { count: 0, examples: [] };
    const share = targeted.length ? d.count / targeted.length : 0;
    const inRefusals = refSkills.get(id) ?? 0;
    const strongDemand = d.count >= minCount && share >= minShare;
    if (!(strongDemand || inRefusals > 0)) continue;
    const status = !have.has(id) ? (unconfirmed.has(id) ? 'non confirmé' : 'absent du profil') : skillById(id).kind === 'skill' && expCount(id) <= 1 && !listed(id) && strongDemand ? 'peu représenté' : null;
    if (!status) continue;
    const s = skillById(id);
    items.push({ skillId: id, label: s.label, kind: s.kind, offers: d.count, share: Math.round(share * 100), refusals: inRefusals, status, examples: d.examples,
      note: status === 'peu représenté' ? `présent dans ${expCount(id)} expérience seulement` : 'aucune preuve dans vos CV : ne pas l\'afficher comme acquis' });
  }
  items.sort((a, b) => b.refusals - a.refusals || b.share - a.share || a.label.localeCompare(b.label));
  const levels = [...new Set(ref.map((r) => r.experience_level).filter(Boolean))];
  return { targeted: targeted.length, items, refusals: { total: Math.max(ref.length, refusalCount(db)), withReason: ref.filter((r) => r.reason).length, levels, profileTypes: ref.map((r) => r.profile_type).filter(Boolean) } };
}

const Ideas = z.object({ ideas: z.array(z.object({ skill_id: z.string(), idea: z.string() })) });
const CLAIM = /(\bj['’]ai\b|\bje ma[iî]trise|vous ma[iî]trisez|vous avez (d[ée]j[àa]|acquis|une exp)|vous poss[ée]dez|\bacquis\b)/i;

/** Pistes proposées par l'IA (facultatif) : retirées si elles présentent une compétence comme déjà acquise. */
export async function improvementIdeas(ctx, opportunities) {
  if (!canUse(ctx.llm, 'insights') || !opportunities.items.length) return [];
  try {
    const items = opportunities.items.slice(0, 6).map((i) => ({ skill_id: i.skillId, label: i.label, status: i.status, offers: i.offers, refusals: i.refusals }));
    const out = await ctx.llm.json({
      system: "Tu proposes des PISTES de progression à un candidat pour des compétences qui reviennent dans les offres qu'il vise. Règles : ce sont des suggestions à entreprendre, JAMAIS des acquis ; n'écris jamais que le candidat possède déjà la compétence ; une idée = une action concrète et réaliste (formation courte, projet personnel, article, bénévolat) en une phrase.",
      content: JSON.stringify(items),
      schema: Ideas,
      task: 'insights',
    });
    const allowed = new Set(items.map((i) => i.skill_id));
    return out.ideas.filter((i) => allowed.has(i.skill_id) && !CLAIM.test(i.idea) && i.idea.length <= 300);
  } catch {
    return [];
  }
}
