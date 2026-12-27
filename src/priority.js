import { isSpontaneous } from './sources/labels.js';
import { norm } from './util/text.js';
import { findCommune } from './util/geo.js';
import { safeJson } from './db/jobs.js';
import { effectiveLetterMode } from './documents/letter-mode.js';
import { companyKnown } from './documents/letter.js';

/**
 * PRIORITÉ = « cette candidature mérite-t-elle mon temps maintenant ? » — distincte du MATCH (« mon profil
 * correspond-il ? »). 100 % déterministe : chaque facteur est une règle lisible, l'IA n'intervient jamais ici.
 */
export const PRIORITY_WEIGHTS = { match: 0.35, goals: 0.15, freshness: 0.15, channel: 0.1, effort: 0.1, quality: 0.1, competition: 0.05 };
export const PRIORITY_LABELS = { match: 'Correspondance (match)', goals: 'Adéquation avec mes objectifs', freshness: 'Fraîcheur de l’offre', channel: 'Clarté du canal de candidature', effort: 'Effort restant', quality: 'Qualité de l’annonce', competition: 'Concurrence probable' };

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const DAY = 86400_000;

export const matchBand = (s) => (s >= 90 ? { key: 'excellent', label: 'EXCELLENTE CORRESPONDANCE' } : s >= 80 ? { key: 'tres-bonne', label: 'TRÈS BONNE CORRESPONDANCE' } : s >= 70 ? { key: 'bonne', label: 'BONNE CORRESPONDANCE' } : s >= 60 ? { key: 'moyenne', label: 'CORRESPONDANCE MOYENNE' } : { key: 'faible', label: 'CORRESPONDANCE FAIBLE' });

/** Canal de candidature réellement disponible (jamais deviné). */
export function channelOf(offer) {
  if (offer.contact_email) return { key: 'email', label: 'E-mail', note: "adresse de candidature publiée dans l'annonce" };
  if (offer.apply_url) return { key: 'portal', label: 'Portail', note: 'formulaire / page de candidature du recruteur' };
  if (offer.url) return { key: 'portal', label: 'Portail', note: "page de l'annonce (canal exact à confirmer)" };
  return { key: 'other', label: 'Autre', note: 'aucun canal identifié' };
}

/** Temps RESTANT estimé pour finaliser, selon l'état d'avancement (minutes, arrondi à 5). */
export function estimateMinutes({ app, offer, channel, letter }) {
  const parts = [];
  const add = (label, m) => m > 0 && parts.push({ label, minutes: m });
  const status = app.status;
  if (['DISCOVERED', 'REVIEW', 'CLOSED'].includes(status)) add("lecture de l'offre et décision", 3);
  if (['DISCOVERED', 'REVIEW', 'CLOSED', 'READY'].includes(status)) {
    const hasLetter = Boolean((app.cover_letter ?? '').trim());
    if (letter.mode === 'short') add(hasLetter ? 'relecture de la lettre courte' : 'lettre courte (génération + relecture)', hasLetter ? 2 : 5);
    if (letter.mode === 'full') add(hasLetter ? 'relecture de la lettre complète' : 'lettre complète (génération + relecture)', hasLetter ? 5 : 12);
    add('contrôle du CV', app.cv_resume_id ? 1 : 3);
    if (app.cv_variant === 'adapted') add('contrôle du CV adapté', 2);
  }
  if (['DISCOVERED', 'REVIEW', 'CLOSED', 'READY', 'APPROVED'].includes(status)) {
    add(channel.key === 'email' ? "envoi de l'e-mail" : channel.key === 'portal' ? 'dépôt sur le portail (formulaire, pièces jointes)' : 'démarche à identifier', channel.key === 'email' ? 2 : channel.key === 'portal' ? 8 : 6);
  }
  const total = parts.reduce((n, p) => n + p.minutes, 0);
  return { minutes: total === 0 ? 0 : Math.max(5, Math.ceil(total / 5) * 5), parts };
}

export function nextAction(app, { channel, ageSinceApplied }) {
  switch (app.status) {
    case 'DISCOVERED':
    case 'REVIEW':
    case 'CLOSED':
      return { key: 'prepare', label: 'Préparer la candidature', post: `/offer/${app.job_id}/prepare` };
    case 'READY':
      return { key: 'review', label: 'Relire et approuver', href: `/offer/${app.job_id}` };
    case 'APPROVED':
      return { key: 'apply', label: channel.key === 'email' ? "Envoyer l'e-mail" : 'Postuler sur le portail', href: `/offer/${app.job_id}/apply` };
    case 'APPLIED':
      return ageSinceApplied != null && ageSinceApplied >= 7 ? { key: 'followup', label: 'Sans réponse : relancer ?', href: `/offer/${app.job_id}` } : { key: 'wait', label: 'En attente de réponse', href: `/offer/${app.job_id}` };
    case 'INTERVIEW':
      return { key: 'interview', label: "Préparer l'entretien", href: `/offer/${app.job_id}/interview` };
    case 'OFFER':
      return { key: 'offer', label: "Examiner l'offre reçue", href: `/offer/${app.job_id}` };
    default:
      return { key: 'view', label: 'Voir', href: `/offer/${app.job_id}` };
  }
}

function freshness(offer, now) {
  if (isSpontaneous(offer)) return { score: 50, note: 'candidature spontanée : aucune date de publication' };
  const d = offer.published_at || offer.discovered_at;
  if (!d) return { score: 50, note: 'date de publication inconnue' };
  const age = Math.max(0, (now - new Date(d)) / DAY);
  const score = age <= 1 ? 100 : age <= 3 ? 90 : age <= 7 ? 75 : age <= 14 ? 55 : age <= 30 ? 30 : 10;
  return { score, note: age < 1 ? "publiée aujourd'hui" : `publiée il y a ${Math.round(age)} j`, age };
}

function quality(offer) {
  const desc = (offer.description ?? '').length;
  const items = [
    [companyKnown(offer), 25, 'entreprise identifiée'],
    [Boolean(offer.salary) || /\d\s*(k€|€|euros)/i.test(offer.description ?? ''), 20, 'salaire indiqué'],
    [desc >= 400, 25, 'description détaillée'],
    [Boolean(offer.location), 10, 'lieu précis'],
    [Boolean(offer.contract_type), 10, 'type de contrat précisé'],
    [Boolean(offer.experience), 10, "niveau d'expérience précisé"],
  ];
  const score = items.reduce((n, [ok, w]) => n + (ok ? w : 0), 0);
  const missing = items.filter(([ok]) => !ok).map(([, , l]) => l);
  return { score, note: missing.length ? `manque : ${missing.join(', ')}` : 'annonce complète' };
}

function goals(offer, breakdown, search) {
  const t = ` ${norm(offer.title)} `;
  const titleHit = (search.targetTitles ?? []).some((x) => t.includes(` ${norm(x)}`));
  const titleScore = titleHit ? 100 : (breakdown?.metier?.score ?? 40) * 0.6;
  const city = findCommune(offer.location)?.name;
  const loc = (search.locations ?? []).find((l) => l.name === city);
  const locScore = loc ? (loc.tier === 1 ? 100 : 75) : (breakdown?.localisation?.score ?? 30) * 0.5;
  const contractScore = !offer.contract_type ? 50 : (search.contractTypes ?? ['CDI', 'CDD']).includes(offer.contract_type) ? 100 : 20;
  return { score: clamp(0.5 * titleScore + 0.3 * locScore + 0.2 * contractScore), note: `${titleHit ? 'intitulé ciblé' : 'intitulé voisin'} · ${loc ? `zone ${loc.tier === 1 ? 'prioritaire' : 'élargie'}` : 'hors zones listées'} · contrat ${offer.contract_type ?? '?'}` };
}

/** Information de concurrence UNIQUEMENT si la source en fournit une (sinon le facteur est ignoré). */
function competition(offer) {
  const raw = offer.rawMeta ?? safeJson(offer.raw, {});
  if (raw?.offresManqueCandidats === true) return { score: 100, known: true, note: 'la source signale un manque de candidats' };
  if (raw?.nombrePostes > 1) return { score: 75, known: true, note: `${raw.nombrePostes} postes à pourvoir` };
  return { score: 50, known: false, note: 'aucune information de concurrence' };
}

/**
 * @param {{offer:object, app:object, config:object, now?:Date}} p — `offer` = ligne job_offers (hydratée), `app` = ligne applications
 */
export function computePriority({ offer, app, config, now = new Date() }) {
  const breakdown = typeof offer.score_breakdown === 'string' ? safeJson(offer.score_breakdown, null) : offer.score_breakdown;
  const channel = channelOf(offer);
  const letter = effectiveLetterMode(app, offer);
  const effort = estimateMinutes({ app, offer, channel, letter });
  const fresh = freshness(offer, now);
  const factors = {
    match: { score: app.match_score ?? 0, note: `match ${app.match_score ?? '—'}/100`, known: true },
    goals: { ...goals(offer, breakdown, config.search), known: true },
    freshness: { ...fresh, known: true },
    channel: { score: { email: 100, portal: 70, other: 20 }[channel.key], note: channel.note, known: true },
    effort: { score: effort.minutes <= 10 ? 100 : effort.minutes <= 20 ? 80 : effort.minutes <= 30 ? 60 : effort.minutes <= 45 ? 40 : 20, note: `~${effort.minutes} min restantes`, known: true },
    quality: { ...quality(offer), known: true },
    competition: competition(offer),
  };
  let wsum = 0;
  let total = 0;
  for (const [k, f] of Object.entries(factors)) {
    if (!f.known) continue;
    wsum += PRIORITY_WEIGHTS[k];
    total += PRIORITY_WEIGHTS[k] * f.score;
  }
  let score = clamp(total / wsum);
  const caps = [];
  if (app.status === 'CLOSED') (score = Math.min(score, 10)), caps.push('offre écartée');
  const applied = app.applied_at ? Math.floor((now - new Date(app.applied_at)) / DAY) : null;
  const strongest = Object.entries(factors).filter(([k, f]) => f.known && k !== 'match').sort((a, b) => b[1].score * PRIORITY_WEIGHTS[b[0]] - a[1].score * PRIORITY_WEIGHTS[a[0]]).slice(0, 2).map(([k]) => PRIORITY_LABELS[k].toLowerCase());
  return {
    score,
    caps,
    band: matchBand(app.match_score ?? 0),
    factors: Object.fromEntries(Object.entries(factors).map(([k, f]) => [k, { label: PRIORITY_LABELS[k], weight: PRIORITY_WEIGHTS[k], score: f.score, note: f.note, known: f.known }])),
    channel,
    letter,
    minutes: effort.minutes,
    minutesParts: effort.parts,
    next: nextAction(app, { channel, ageSinceApplied: applied }),
    ageDays: fresh.age ?? null,
    explanation: `Priorité ${score}/100 : ${(app.match_score ?? 0) >= 80 ? 'très bon match' : 'match correct'}, porté surtout par ${strongest.join(' et ')}${effort.minutes ? `, ~${effort.minutes} min pour finaliser` : ''}.`,
  };
}
