import { nb } from '../util/accord.js';
import { forAi } from '../intake/posting-guard.js';
import { norm } from '../util/text.js';
import { isSpontaneous } from '../sources/labels.js';
import { detectSkills, skillById, TAXONOMY } from '../profile/taxonomy.js';
import { locationScore } from '../util/geo.js';
import { relevantYears } from './domain.js';

export const WEIGHTS = { metier: 0.25, competences: 0.25, experience: 0.15, localisation: 0.15, contrat: 0.1, seniorite: 0.05, autres: 0.05 };
export const LABELS = { metier: 'Adéquation du métier', competences: 'Adéquation des compétences', experience: 'Expérience', localisation: 'Localisation', contrat: 'Type de contrat', seniorite: 'Niveau de séniorité', autres: 'Autres critères' };

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const offerText = (o) => `${o.title}\n${o.description ?? ''}\n${(o.skills ?? []).join('\n')}`;

// ── Métier ────────────────────────────────────────────────────────────────────────────────
const TITLE_RULES = [
  { re: /\b(directeur|directrice|dircom|vp|vice president|head of|chief)\b/, score: 45, note: 'poste de direction (au-dessus de votre profil)' },
  { re: /charg(?:ee?)(?: e)? de communication (interne|externe|digitale?|numerique|institutionnelle?|editoriale?|corporate|web|rse|publique|media)/, score: 100, note: 'intitulé quasi identique à votre cible' },
  { re: /charg(?:ee?)(?: e)? de communication/, score: 97, note: 'intitulé « chargé de communication »' },
  { re: /(business develop|developpeu?r?s?e? commercial|charge(?: e)? de developpement commercial|charge(?: e)? d affaires|ingenieur(?:e)? d affaires|ingenieur(?:e)? commercial|sales development|\bsdr\b|\bbdr\b|account executive|commercial(?:e)? b2b|attache(?: e)? commercial)/, score: 88, note: 'poste de développement commercial' },
  { re: /(chef|cheffe) de projets? communication|responsable (de la |des )?(communication|com)\b|communication manager|referent communication|responsable communication/, score: 90, note: 'poste de responsable / chef de projet communication' },
  { re: /(responsable|chef de projet|manager) .*communication (interne|externe|digitale|corporate|institutionnelle|editoriale)/, score: 88, note: 'responsable communication spécialisé' },
  { re: /(charg(?:ee?)|assistant|assistante|gestionnaire|collaborateur|collaboratrice) .{0,25}(communication|com)\b/, score: 82, note: 'poste de communication (intitulé voisin)' },
  { re: /(community manager|social media|charg(?:ee?)(?: e)? de (contenu|contenus)|redact(eur|rice)|content manager|journaliste|attache(?: e)? de presse|charg(?:ee?)(?: e)? de relations (presse|medias|publiques)|charg(?:ee?)(?: e)? de marketing digital|charg(?:ee?)(?: e)? de communication marketing)/, score: 68, note: 'métier proche (contenu / relations presse / réseaux sociaux)' },
  { re: /(marketing|brand|evenementiel|event|chef de projet digital|webmaster)/, score: 42, note: 'métier connexe, moins aligné' },
  { re: /communication/, score: 50, note: 'le mot « communication » apparaît dans l’intitulé' },
];

export function scoreMetier(offer, search = null) {
  const t = norm(offer.title);
  const rule = TITLE_RULES.find((r) => r.re.test(t));
  let score = rule?.score ?? 10;
  let note = rule?.note ?? "l'intitulé ne correspond pas à un métier ciblé";
  // intitulé listé dans l'une de vos CIBLES (config/search.json → targets) : correspondance maximale, sauf poste de direction
  const hit = rule?.score !== 45 && (search?.targets ?? []).find((tg) => (tg.titles ?? []).some((x) => ` ${t} `.includes(` ${norm(x)} `) || t.startsWith(norm(x))));
  if (hit && score < 97) (score = 97), (note = `intitulé ciblé (« ${hit.label} »)`);
  if (!rule && !hit) {
    const occ = (norm(offer.description ?? '').match(/communication/g) || []).length;
    if (occ >= 5) (score = 30), (note = 'intitulé éloigné mais description très orientée communication');
  }
  if (/\bjunior|debutant\b/.test(t)) score = Math.min(100, score + 3);
  return { score: clamp(score), note, senior: rule?.score === 45, target: hit ? hit.id : null };
}

// ── Compétences ───────────────────────────────────────────────────────────────────────────
export function requiredSkills(offer) {
  if (isSpontaneous(offer)) return detectSkills(offer.title); // pas d'annonce : seul le métier visé compte
  return [...new Set([...detectSkills(`${offer.title}\n${(offer.skills ?? []).join('\n')}`), ...detectSkills(forAi(offer.description ?? ''))])];
}

export function scoreCompetences(offer, profile) {
  const req = requiredSkills(offer);
  const have = new Set(profile.skills.detected.map((s) => s.id));
  for (const id of profile.skills.confirmed_by_candidate ?? []) have.add(id);
  const weak = new Set((profile.skills.user_stated_unconfirmed ?? []).map((s) => s.id));
  const haveGroups = new Set([...have].map((id) => skillById(id)?.group).filter(Boolean));
  const matched = [];
  const partial = [];
  const missing = [];
  let sum = 0;
  for (const id of req) {
    const s = skillById(id);
    if (have.has(id)) (sum += 1), matched.push(s.label);
    else if (weak.has(id)) (sum += 0.6), partial.push(`${s.label} (cité dans votre demande mais absent du CV)`);
    else if (s.group && haveGroups.has(s.group)) (sum += 0.4), partial.push(`${s.label} (compétence voisine)`);
    else missing.push(s.label);
  }
  let score = req.length ? (100 * sum) / req.length : 60;
  if (req.length && req.length < 4) score = score * (req.length / 4) + 65 * (1 - req.length / 4); // peu d'indices → on tempère
  return { score: clamp(score), matched, partial, missing, requiredCount: req.length, note: req.length ? `${matched.length}/${req.length} compétences demandées retrouvées dans vos CV${partial.length ? nb` (+${partial.length} partielle(s))` : ''}` : 'aucune compétence précise détectée dans l’annonce' };
}

// ── Expérience & séniorité ────────────────────────────────────────────────────────────────
export function requiredYears(offer) {
  const t = norm(`${offer.experience ?? ''} ${offer.description ?? ''}`);
  if (/debutant accepte|debutant\(e\) accepte|jeune diplome/.test(t)) return { years: 0, beginner: true };
  const ranges = [...t.matchAll(/(\d{1,2})\s*(?:a|-|to)\s*(\d{1,2})\s*ans?/g)].map((m) => Number(m[1]));
  const singles = [...t.matchAll(/(?:minimum|au moins|plus de|experience de|exp\.? de|justifiez d'?une? experience de|\+)?\s*(\d{1,2})\s*(?:ans?|annees?)\b(?:\s*d['e ]\s*experience|\s*minimum|\s*\(s\))?/g)].map((m) => Number(m[1]));
  const cand = [...ranges, ...singles].filter((n) => n > 0 && n < 25);
  return cand.length ? { years: Math.min(...cand), beginner: false } : { years: null, beginner: false };
}

export function scoreExperience(offer, profile) {
  const rel = relevantYears(profile, offer); // années PERTINENTES pour le domaine de l'offre
  const have = rel.years;
  const where = rel.scope === 'total' ? 'dans vos CV' : rel.scope;
  const { years, beginner } = requiredYears(offer);
  if (beginner) return { score: 88, note: 'débutant accepté', required: 0, have, scope: rel.scope };
  if (years == null) return { score: 70, note: "niveau d'expérience non précisé", required: null, have, scope: rel.scope };
  const gap = years - have;
  const score = gap <= 0.5 ? 100 : gap <= 1.5 ? 80 : gap <= 2.5 ? 55 : gap <= 3.5 ? 35 : 15;
  return { score, note: nb`${years} an(s) demandé(s) · ≈${have} an(s) ${where}`, required: years, have, scope: rel.scope };
}

export function scoreSeniorite(offer, profile, metier) {
  const t = norm(`${offer.title} ${offer.experience ?? ''}`);
  const { years } = requiredYears(offer);
  let score = 85;
  let note = 'niveau cohérent avec votre parcours';
  if (/\b(junior|debutant|jeune diplome)\b/.test(t)) (score = 85), (note = 'poste junior (niveau légèrement inférieur au vôtre)');
  else if (/\b(senior|confirme|experimente|expert)\b/.test(t) || (years != null && years >= 8)) (score = 30), (note = 'poste senior / expérimenté');
  else if (metier.senior || (years != null && years >= 6)) (score = 20), (note = 'niveau direction');
  else if (/\bresponsable\b|\bchef de projet\b|\bmanager\b/.test(t)) (score = 78), (note = 'poste de responsable (un cran au-dessus)');
  else if ((years != null && years >= 2 && years <= 5) || /charg(?:ee?)(?: e)? de communication/.test(t)) (score = 100), (note = 'niveau chargé de communication (2-5 ans)');
  return { score, note };
}

// ── Contrat ───────────────────────────────────────────────────────────────────────────────
export function scoreContrat(offer) {
  const c = offer.contract_type ?? offer.contractType ?? null;
  const table = { CDI: [100, 'CDI'], CDD: [100, 'CDD'], INTERIM: [25, 'intérim'], FREELANCE: [20, 'freelance'], STAGE: [0, 'stage'], ALTERNANCE: [0, 'alternance'] };
  if (!c) return { score: 60, note: 'type de contrat non précisé' };
  const [score, note] = table[c] ?? [40, c];
  return { score, note };
}

export const hasSalary = (offer) => Boolean(offer.salary) || /\d[\d\s.,]*\s*(k\s?€|k€|€|euros?|keur)\s*(brut|net|\/|par|annuel|mensuel)?/i.test(offer.description ?? '') && /(salaire|r[ée]mun[ée]ration|brut|net|annuel|mensuel|€ ?\/)/i.test(offer.description ?? '');

// ── Autres critères ───────────────────────────────────────────────────────────────────────
export function scoreAutres(offer) {
  const t = norm(offerText(offer));
  let score = 55;
  const notes = [];
  const tags = [];
  if (/\brse\b|developpement durable|responsabilite societale|mecenat|\bess\b|economie sociale/.test(t)) (score += 15), notes.push('thématique RSE'), tags.push('thématique RSE');
  if (/(ministere|tribunal|collectivite|mairie|prefecture|region|departement|etablissement public|agence regionale|haute autorite|organisme public|fonction publique|institution|association|fondation)/.test(t)) (score += 15), notes.push('environnement institutionnel / associatif'), tags.push('environnement institutionnel / associatif');
  if (/(grand groupe|groupe international|cac ?40|multinationale|entreprise de plus de \d{3,})/.test(t)) (score += 10), notes.push('grand groupe'), tags.push('grand groupe');
  if (/teletravail/.test(t)) (score += 5), notes.push('télétravail possible');
  if (hasSalary(offer)) (score += 5), notes.push('salaire indiqué');
  return { score: clamp(score), note: notes.join(', ') || 'rien de particulier', tags };
}

// ── Localisation ──────────────────────────────────────────────────────────────────────────
export function scoreLocalisation(offer, search = null) {
  const r = locationScore({ location: offer.location, insee: offer.insee, latitude: offer.latitude, longitude: offer.longitude, remote: offer.remote }, search?.location ?? null);
  return { score: r.score, note: r.detail };
}

export const PLAFOND_HORS_METIER = 45;
export const PLAFOND_ECART = 55;

/** Assemble les sous-scores (0-100) en un score pondéré. Plafonne si le métier ne correspond pas du tout. */
export function combine(parts) {
  let total = 0;
  for (const k of Object.keys(WEIGHTS)) total += WEIGHTS[k] * parts[k].score;
  let capped = null;
  if (parts.metier.score < 30 && total > PLAFOND_HORS_METIER) (capped = `plafonné à ${PLAFOND_HORS_METIER} : le métier ne correspond pas`), (total = PLAFOND_HORS_METIER);
  if (parts.contrat.score === 0 && total > 20) (capped = 'plafonné à 20 : stage / alternance'), (total = 20);
  if (parts.experience.score <= 15 && total > PLAFOND_ECART) (capped = `plafonné à ${PLAFOND_ECART} : expérience demandée très supérieure à la vôtre`), (total = PLAFOND_ECART);
  if (parts.localisation.score <= 25 && total > PLAFOND_ECART) (capped = `plafonné à ${PLAFOND_ECART} : hors de votre zone de recherche (sans télétravail complet)`), (total = PLAFOND_ECART);
  return { total: clamp(total), capped };
}

export function heuristicParts(offer, profile, search = null) {
  const metier = scoreMetier(offer, search);
  return {
    metier,
    competences: scoreCompetences(offer, profile),
    experience: scoreExperience(offer, profile),
    localisation: scoreLocalisation(offer, search),
    contrat: scoreContrat(offer),
    seniorite: scoreSeniorite(offer, profile, metier),
    autres: scoreAutres(offer),
  };
}

export { TAXONOMY };
