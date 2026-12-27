/**
 * Fiche d'une offre : complétude, récupération automatique de l'annonce (Choisir le service public, puis lecture générique)
 * et personne à contacter (nom, fonction). Sans annonce lisible, aucune lettre n'est rédigée par l'IA.
 */
import { createPoliteReader, htmlToText, ScrapeBlockedError } from './sources/scrape.js';
import { parseDetailPage } from './sources/service-public.js';
import { enrichOne } from './sources/ad-reader.js';
import { completeOffer, safeJson } from './db/jobs.js';
import { companyKnown } from './documents/letter.js';

export const MIN_AD_CHARS = 40; // comme la saisie manuelle d’une annonce (completeOffer)

/** L'annonce est-elle assez complète pour rédiger une lettre ? Description lisible requise ; entreprise inconnue = simple remarque. */
export function offerReadiness(offer) {
  const desc = String(offer?.description ?? '').trim();
  const raw = offer?.rawMeta ?? safeJson(offer?.raw, {});
  const missing = [];
  if (desc.length < MIN_AD_CHARS || raw.incomplete === true) missing.push('le texte de l’annonce (missions, profil recherché)');
  const warnings = [];
  if (!companyKnown(offer ?? {})) warnings.push('le nom de l’institution ou de l’entreprise');
  return {
    ready: missing.length === 0,
    missing,
    warnings,
    message: missing.length ? `Annonce incomplète : il manque ${missing.join(' et ')}. Récupérez l’annonce depuis le site ou complétez-la à la main avant de générer.` : '',
  };
}

const NOT_NAMES = /^(Direction|Service|Pôle|Mairie|Ville|Département|Région|Courriel|Mail|Téléphone|Tel|Contact|Adresse|Madame, Monsieur)\b/i;
const ROLE_WORDS = /directeur|directrice|responsable|chargé|chargée|chef|cheffe|gestionnaire|attaché|attachée|drh|ressources humaines|conseill|coordinat|adjoint|référent|recrutement/i;

/** Personne à contacter, si la page la nomme : { name, civility, role } ou null. Information à vérifier, jamais inventée. */
export function contactFromText(text) {
  const t = String(text ?? '').replace(/\r/g, '');
  const m = t.match(/(?:personne à contacter|contact|renseignements(?: complémentaires)?(?: auprès de)?|à l['’]attention de|interlocut(?:eur|rice))\s*:?\s*([^\n]{3,140})/i);
  if (!m) return null;
  let rest = m[1].replace(/[.;]+$/, '').trim();
  let civility = '';
  const civ = rest.match(/^(Madame|Mme|Monsieur|M\.|Mr)\s+/i);
  if (civ) {
    civility = /^m(adame|me)/i.test(civ[1]) ? 'Madame' : 'Monsieur';
    rest = rest.slice(civ[0].length);
  }
  const nm = rest.match(/^([A-ZÀ-Ý][\p{L}'’-]+(?:\s+[A-ZÀ-Ý][\p{L}'’-]+){0,2})/u);
  if (!nm || NOT_NAMES.test(nm[1])) return null;
  // la fonction s'arrête où la phrase suivante commence (les paragraphes ne sont pas toujours séparés par un saut de ligne)
  const roleRaw = rest.slice(nm[0].length).replace(/^[\s,;:–-]+/, '').split(/[;(]/)[0].split(/\s+(?=(?:Envoyer|Adresser|Merci|Pour|Date|Courriel|Mail|Téléphone|Tel|Tél|Retrouvez|Postuler|Les|La|Le|Vous|Votre|Candidature|Dossier|Clôture|Lieu|Poste|Contact)\b)/)[0].trim();
  return { name: nm[1].trim(), civility, role: ROLE_WORDS.test(roleRaw) ? roleRaw.slice(0, 80) : '' };
}

/** Interlocuteur connu pour la candidature (offre, puis contacts saisis) : { name, civility, role } ou null. */
export function contactFor(db, offer, applicationId) {
  const raw = offer?.rawMeta ?? {};
  if (raw.contactName) return { name: raw.contactName, civility: raw.contactCivility ?? '', role: raw.contactRole ?? '' };
  const c = applicationId ? db.prepare("SELECT name, role FROM contacts WHERE application_id = ? AND COALESCE(name, '') <> '' ORDER BY id LIMIT 1").get(applicationId) : null;
  return c ? { name: c.name, civility: '', role: c.role ?? '' } : null;
}

function saveContact(db, jobId, { contact, email, company }) {
  const app = db.prepare('SELECT id FROM applications WHERE job_id = ?').get(jobId);
  if (!app || (!contact && !email)) return;
  const dup = db.prepare(`SELECT 1 FROM contacts WHERE application_id = ? AND ((? <> '' AND LOWER(COALESCE(email, '')) = LOWER(?)) OR (? <> '' AND LOWER(COALESCE(name, '')) = LOWER(?)))`)
    .get(app.id, email ?? '', email ?? '', contact?.name ?? '', contact?.name ?? '');
  if (dup) return;
  db.prepare('INSERT INTO contacts (application_id, company, name, email, role, source, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(app.id, company ?? null, contact?.name ?? null, email ?? null, contact?.role ?? null, 'fiche de l’offre', new Date().toISOString());
}

/**
 * Récupère l'annonce depuis son site. Choisir le service public : fiche lue, description, e-mail et personne à contacter.
 * Autres sites : lecture générique (données structurées). @returns {{ok:boolean, reason?:string}}
 */
export async function fetchOfferDetails(ctx, jobId, { fetchImpl, sleep } = {}) {
  const { db } = ctx;
  const row = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(jobId);
  if (!row?.url) return { ok: false, reason: 'aucun lien vers l’annonce' };
  const isCsp = row.source === 'service-public' || /choisirleservicepublic\.gouv\.fr/i.test(row.url);
  if (!isCsp) return enrichOne(ctx, jobId, { fetchImpl, sleep });
  try {
    const reader = createPoliteReader({ fetchImpl, sleep, delayMs: 800 });
    const html = await reader.get(row.url);
    const d = parseDetailPage(html);
    if (!d?.description || d.description.length < 40) return { ok: false, reason: 'la fiche ne contient pas le texte de l’annonce' };
    const contact = contactFromText(htmlToText(html));
    const anonymous = !row.company || /non communiqu/i.test(row.company);
    completeOffer(db, jobId, { description: d.description, company: anonymous ? d.raw?.organisation : undefined, via: 'choisir le service public' });
    const raw = {
      ...safeJson(db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(jobId).raw, {}),
      organisation: d.raw?.organisation ?? null, deadline: d.raw?.deadline ?? null,
      ...(contact ? { contactName: contact.name, contactCivility: contact.civility, contactRole: contact.role } : {}),
    };
    db.prepare("UPDATE job_offers SET raw = ?, contact_email = COALESCE(NULLIF(contact_email, ''), ?), published_at = COALESCE(published_at, ?) WHERE id = ?")
      .run(JSON.stringify(raw), d.contactEmail ?? null, d.publishedAt ?? null, jobId);
    saveContact(db, jobId, { contact, email: d.contactEmail, company: raw.organisation ?? row.company });
    return { ok: true, contact, email: d.contactEmail ?? null };
  } catch (e) {
    const blocked = e instanceof ScrapeBlockedError;
    return { ok: false, blocked, reason: blocked ? 'le site refuse la lecture automatique' : e.message };
  }
}

/**
 * Rend l'annonce exploitable : déjà complète, sinon récupération automatique. `afterFetch` (nouvelle notation) est facultatif.
 * @returns {{ready:boolean, message:string, fetched?:boolean}}
 */
export async function ensureOfferReady(ctx, jobId, { getFull, afterFetch, fetchImpl, sleep } = {}) {
  let full = getFull(ctx.db, jobId);
  let r = offerReadiness(full.offer);
  if (r.ready) return { ready: true, message: '' };
  const f = await fetchOfferDetails(ctx, jobId, { fetchImpl, sleep });
  if (f.ok) {
    await afterFetch?.(jobId);
    full = getFull(ctx.db, jobId);
    r = offerReadiness(full.offer);
    if (r.ready) return { ready: true, message: '', fetched: true };
  }
  return { ready: false, message: `${r.message}${f.ok ? '' : ` (lecture automatique impossible : ${f.reason})`}` };
}
