import { normalizeContract, detectRemote, EMAIL_RE } from './offer.js';
import { findCommune } from '../util/geo.js';
import { normalizeUrl } from '../util/text.js';

const SITES = [
  [/apec\.fr/, 'apec'],
  [/welcometothejungle\.com/, 'wttj'],
  [/indeed\./, 'indeed'],
  [/linkedin\.com/, 'linkedin'],
  [/francetravail\.fr|pole-emploi\.fr/, 'francetravail'],
  [/hellowork\.com/, 'hellowork'],
  [/jobteaser\.com/, 'jobteaser'],
  [/cadremploi\.fr/, 'cadremploi'],
  [/talent\.com|jooble|monster\./, 'jobboard'],
];

export function siteFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    return SITES.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www\./, '');
  } catch {
    return 'manuel';
  }
}

/** Extraction prudente de champs depuis un texte d'annonce collé (sans IA). Les champs absents restent null. */
export function parsePastedOffer(text) {
  const t = String(text ?? '').trim();
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const find = (re) => (t.match(re) || [])[1]?.trim() ?? null;
  const commune = findCommune(t.slice(0, 1500));
  return {
    title: find(/^(?:intitul[ée]|poste|titre)\s*[:\-]\s*(\S.*)$/im) ?? lines[0] ?? null,
    company: find(/^(?:entreprise|soci[ée]t[ée]|employeur)\s*[:\-]\s*(\S.*)$/im),
    location: find(/^(?:lieu|localisation|localisation du poste)\s*[:\-]\s*(\S.*)$/im) ?? commune?.name ?? null,
    contract: /\bCDI\b/.test(t) ? 'CDI' : /\bCDD\b/.test(t) ? 'CDD' : null,
    salary: find(/^(?:salaire|r[ée]mun[ée]ration)\s*[:\-]\s*(\S.*)$/im),
    contactEmail: (t.match(EMAIL_RE) || [])[0] ?? null,
  };
}

/**
 * Offre ajoutée à la main (URL + texte de l'annonce). Aucune requête n'est faite vers le site :
 * c'est la voie à utiliser pour les sources qui n'autorisent pas l'automatisation (Indeed, LinkedIn, APEC, WTTJ…).
 */
export function buildManualOffer({ url, title, company, location, contract, salary, description, publishedAt, contactEmail }) {
  const guess = parsePastedOffer(description ?? '');
  const finalTitle = (title || guess.title || '').trim();
  if (!finalTitle) throw new Error("Titre de l'offre manquant");
  if (!url && !description) throw new Error("Fournissez au moins l'URL ou le texte de l'annonce");
  return {
    source: `manual:${url ? siteFromUrl(url) : 'texte'}`,
    sourceId: null,
    url: url ? normalizeUrl(url) : null,
    title: finalTitle,
    company: company || guess.company || 'Entreprise non communiquée',
    location: location || guess.location || null,
    contractType: normalizeContract(contract) ?? guess.contract ?? null,
    salary: salary || guess.salary || null,
    description: description ?? '',
    skills: [],
    remote: detectRemote(description),
    publishedAt: publishedAt ?? null,
    contactEmail: contactEmail || guess.contactEmail || null,
    applyUrl: url ? normalizeUrl(url) : null,
  };
}
