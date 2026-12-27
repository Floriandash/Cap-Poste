import { norm, sha256, normalizeUrl } from '../util/text.js';
import { findCommune } from '../util/geo.js';

/** Titre sans bruit (H/F, codes, type de contrat…) pour comparer deux annonces. */
export function cleanTitle(title) {
  return norm(title)
    .replace(/\b(h f|f h|h\/f|f\/h|h-f|f-h|m f|m\/f)\b/g, ' ')
    .replace(/\b(cdi|cdd|temps plein|temps partiel|urgent|poste|ref\s*\w+)\b/g, ' ')
    .replace(/(^|\s)(e|es|ee|ees)(?=\s|$)/g, ' ') // « chargé(e) », « chargé·e »
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ville normalisée (« 75 - PARIS 8E ARRONDISSEMENT » → « paris »). */
export function cityKey(location) {
  const c = findCommune(location);
  if (c) return norm(c.name);
  return norm(String(location ?? '').replace(/^\s*\d{2,5}\s*[-–]\s*/, '').replace(/\(\d{2,5}\)/, ''));
}

export function fingerprint(o) {
  const company = norm(o.company || '');
  const base = company && !/non communiqu/.test(company) ? company : `anon:${sha256(norm(o.description || '').slice(0, 300)).slice(0, 12)}`;
  return sha256(`${base}|${cleanTitle(o.title)}|${cityKey(o.location)}`);
}

export function contentHash(o) {
  return sha256(`${cleanTitle(o.title)}|${norm(o.company || '')}|${norm(o.description || '').slice(0, 1500)}`);
}

/**
 * Motif SQL (LIKE) identifiant la fiche d'un site d'emploi quelle que soit la forme du lien (alerte e-mail, JobSpy, partage…).
 * Permet de rapprocher une alerte LinkedIn/Indeed/HelloWork/APEC/WTTJ d'une offre déjà trouvée par une autre voie, même sans nom d'entreprise.
 */
export function siteJobPattern(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const esc = (x) => String(x).replace(/[\\%_]/g, (c) => `\\${c}`);
  let m;
  if (/linkedin\.com$/.test(host) && (m = u.pathname.match(/jobs\/view\/(?:[^/?#]*-)?(\d{6,})/))) return `%linkedin.com/%jobs/view/%${m[1]}%`;
  if (/indeed\./.test(host) && u.searchParams.get('jk')) return `%indeed.%jk=${esc(u.searchParams.get('jk'))}%`;
  if (/hellowork\.com$/.test(host) && (m = u.pathname.match(/emplois\/(\d+)/))) return `%hellowork.com/%emplois/${m[1]}.html%`;
  if (/apec\.fr$/.test(host) && (m = u.pathname.match(/detail-offre\/(\w+)/))) return `%apec.fr/%detail-offre/${esc(m[1])}%`;
  if (/welcometothejungle\.com$/.test(host) && (m = u.pathname.match(/companies\/[^/]+\/jobs\/([^/?#]+)/))) return `%welcometothejungle.com/%/jobs/${esc(m[1])}%`;
  return null;
}

/**
 * Cherche une offre déjà connue : URL → (source, id) → empreinte entreprise+titre+lieu → hash du contenu.
 * @returns {{id:number, reason:string}|null}
 */
export function findDuplicate(db, offer) {
  const urlKey = normalizeUrl(offer.url);
  if (urlKey) {
    const r = db.prepare('SELECT id FROM job_offers WHERE url_key = ?').get(urlKey);
    if (r) return { id: r.id, reason: 'même URL' };
  }
  for (const link of [offer.url, offer.applyUrl]) {
    const pat = siteJobPattern(link);
    if (!pat) continue;
    const r = db.prepare("SELECT id FROM job_offers WHERE url LIKE ? ESCAPE '\\' OR apply_url LIKE ? ESCAPE '\\'").get(pat, pat);
    if (r) return { id: r.id, reason: 'même fiche sur le site (lien commun)' };
  }
  if (offer.sourceId) {
    const r = db.prepare('SELECT id FROM job_offers WHERE source = ? AND source_id = ?').get(offer.source, String(offer.sourceId));
    if (r) return { id: r.id, reason: "même identifiant d'offre" };
  }
  // identifiant natif de la plateforme (ex. linkedin:123) : une même annonce reçue par alerte puis trouvée par une autre voie
  const nativeKey = offer.raw?.nativeKey;
  if (nativeKey) {
    const r = db.prepare("SELECT id FROM job_offers WHERE json_extract(raw, '$.nativeKey') = ?").get(nativeKey);
    if (r) return { id: r.id, reason: 'même identifiant natif de la plateforme' };
  }
  const fp = fingerprint(offer);
  const r2 = db.prepare('SELECT id FROM job_offers WHERE fingerprint = ?').get(fp);
  if (r2) return { id: r2.id, reason: 'même entreprise + titre + lieu' };
  const r3 = db.prepare('SELECT id FROM job_offers WHERE content_hash = ?').get(contentHash(offer));
  if (r3) return { id: r3.id, reason: "même contenu d'annonce" };
  return null;
}
