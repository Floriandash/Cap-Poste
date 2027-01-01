import { nb } from './util/accord.js';
import { getFull } from './applications.js';
import { loadProfile } from './profile/build.js';
import { humanPunctuation } from './util/text.js';
import { computePriority } from './priority.js';
import { requiredSkills, requiredYears } from './matching/heuristics.js';
import { pickEvidence, roleOf, companyKnown, BANNED } from './documents/letter.js';
import { skillById, detectSkills } from './profile/taxonomy.js';
import { evidenceFor } from './profile/evidence.js';
import { LETTER_MODES } from './documents/letter-mode.js';
import { findUnsupportedClaims } from './matching/guard.js';
import { norm } from './util/text.js';

const period = (e) => `${e.start ?? ''}${e.end && e.end !== e.start ? '–' + e.end : ''}`;
const lc = (s) => (/^[A-Z]{2,}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

/** ≤ 3 raisons, classées par force ; chacune s'appuie sur un fait mesurable (jamais sur une impression). */
function reasons({ offer, profile, priority, breakdown }) {
  const c = [];
  const sameRole = profile.experiences.find((e) => norm(e.title) === norm(roleOf(offer.title)));
  if (sameRole) c.push({ w: 100, text: `Vous avez déjà occupé ce poste : ${sameRole.title} — ${sameRole.employer} (${period(sameRole)}).` });
  else if ((breakdown?.metier?.score ?? 0) >= 90) c.push({ w: 90, text: `Intitulé « ${offer.title} » : quasi identique à votre cible.` });
  const have = new Set(profile.skills.detected.map((s) => s.id));
  const matched = requiredSkills(offer).filter((id) => have.has(id)).map((id) => skillById(id).label);
  if (matched.length >= 2) c.push({ w: 80 + Math.min(matched.length, 6), text: `${matched.length} compétences demandées figurent dans vos CV : ${matched.slice(0, 4).join(', ')}.` });
  if ((breakdown?.localisation?.score ?? 0) >= 90) c.push({ w: 75, text: `Lieu très pratique : ${breakdown.localisation.note}.` });
  if (priority.factors.goals.score >= 90) c.push({ w: 70, text: `Dans vos critères : ${priority.factors.goals.note}.` });
  if ((breakdown?.autres?.score ?? 0) >= 70 && breakdown.autres.note) c.push({ w: 60, text: `Contexte qui vous correspond : ${breakdown.autres.note}.` });
  if (priority.channel.key === 'email') c.push({ w: 50, text: "Candidature simple : l'annonce publie une adresse e-mail." });
  if (priority.ageDays != null && priority.ageDays <= 3) c.push({ w: 45, text: 'Offre très récente : les premiers candidats sont souvent les plus lus.' });
  return c.sort((a, b) => b.w - a.w).slice(0, 3).map((x) => x.text);
}

/** ≤ 3 éléments du profil RÉEL à mettre en avant, avec leur source (CV d'où ils viennent). */
function highlights({ offer, profile }) {
  const out = pickEvidence(offer, profile, 3).map(({ e, best }) => ({
    kind: 'réalisation',
    text: `${e.title} — ${e.employer} (${period(e)}) : ${best.text}`,
    proof: best.evidence?.cv ?? [],
  }));
  if (out.length < 3) {
    const req = new Set(requiredSkills(offer));
    for (const s of profile.skills.detected.filter((x) => x.kind === 'tool' && req.has(x.id))) {
      if (out.length >= 3) break;
      const ev = evidenceFor(profile, s.id);
      out.push({ kind: 'outil', text: `${s.label}${ev?.snippet ? ` — « ${ev.snippet} »` : ''}`, proof: ev?.cv ?? [] });
    }
  }
  return out.slice(0, 3);
}

/** 3 à 5 attentes du recruteur lues dans l'offre, chacune comparée à votre profil. */
function recruiterWants({ offer, profile }) {
  const have = new Set(profile.skills.detected.map((s) => s.id));
  const weak = new Set((profile.skills.user_stated_unconfirmed ?? []).map((s) => s.id));
  const title = new Set(detectSkills(offer.title));
  const skills = requiredSkills(offer)
    .sort((a, b) => Number(title.has(b)) - Number(title.has(a)))
    .slice(0, 3)
    .map((id) => ({ text: skillById(id).label, status: have.has(id) ? 'ok' : weak.has(id) ? 'partial' : 'missing' }));
  const out = [...skills];
  const yrs = requiredYears(offer);
  if (yrs.years != null && !yrs.beginner) out.push({ text: nb`${yrs.years} an(s) d'expérience`, status: yrs.years <= (profile.experience_years_estimate ?? 0) + 0.5 ? 'ok' : 'missing' });
  if (yrs.beginner) out.push({ text: 'Débutant accepté', status: 'ok' });
  if (/anglais/i.test(offer.description ?? '')) out.push({ text: 'Anglais', status: 'partial' });
  if (offer.contract_type) out.push({ text: `Contrat ${offer.contract_type}${offer.remote ? ` · ${offer.remote}` : ''}`, status: 'ok' });
  return out.slice(0, 5);
}

/** Message court (e-mail ou LinkedIn) : 1 fait vérifié, aucune formule générique, validé par le garde-fou. */
export function recruiterMessage({ offer, profile }) {
  const id = profile.identity;
  const role = roleOf(offer.title);
  const ev = pickEvidence(offer, profile, 1)[0];
  const fact = ev ? `Dans mon poste de ${lc(ev.e.title)} (${ev.e.employer}, ${period(ev.e)}) : ${lc(ev.best.text).replace(/[.\s]+$/, '')}.` : '';
  const company = companyKnown(offer) ? ` chez ${offer.company}` : '';
  const email = `Bonjour,\n\nVotre offre de ${role}${company} m'intéresse. ${fact} Mon CV est joint. Seriez-vous disponible pour un court échange ?\n\n${id.full_name}`.replace(/ {2,}/g, ' ');
  const short = `Bonjour, votre offre de ${role}${company} m'intéresse${ev ? ` : ${lc(ev.best.text).replace(/[.\s]+$/, '').slice(0, 140)}` : ''}. Puis-je vous envoyer mon CV ? ${id.first_name ?? ''}`.replace(/ {2,}/g, ' ').trim();
  const issues = [...findUnsupportedClaims(email, { profile, offer }), ...BANNED.filter((b) => ` ${norm(email)} `.includes(` ${norm(b)} `)).map((b) => `formule à éviter : ${b}`)];
  return { email: humanPunctuation(email), linkedin: humanPunctuation(short.length > 300 ? short.slice(0, 297) + '…' : short), issues };
}

/**
 * Brief de candidature complet pour une offre (tout est déterministe ; l'IA n'est pas nécessaire).
 * @returns {object|null}
 */
export function buildBrief(ctx, jobId, { now = new Date() } = {}) {
  const full = getFull(ctx.db, jobId);
  const profile = loadProfile(ctx.db);
  if (!full || !profile) return null;
  const { offer, app, vigilance, breakdown } = full;
  const priority = computePriority({ offer, app, config: ctx.config, now });
  return {
    jobId,
    priority,
    reasons: reasons({ offer, profile, priority, breakdown }),
    highlights: highlights({ offer, profile }),
    recruiterWants: recruiterWants({ offer, profile }),
    vigilance,
    cv: { label: app.cv_used, reason: app.cv_reason, variant: app.cv_variant },
    letter: { mode: priority.letter.mode, label: LETTER_MODES[priority.letter.mode], reason: priority.letter.reason, chosen: priority.letter.chosen },
    message: recruiterMessage({ offer, profile }),
  };
}
