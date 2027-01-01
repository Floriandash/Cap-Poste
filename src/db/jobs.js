import { now } from './index.js';
import { normalizeUrl, safeHttpUrl } from '../util/text.js';
import { fingerprint, contentHash, findDuplicate } from '../matching/dedupe.js';
import { logEvent } from '../events.js';
import { cleanPosting } from '../intake/posting-guard.js';

/**
 * Enregistre une offre normalisée si elle est nouvelle (et crée sa ligne `applications` en DISCOVERED).
 * @returns {{status:'inserted'|'duplicate', id:number, reason?:string}}
 */
/** SQLite ne lie que nombres, textes, BigInt, buffers et null : un booléen ou un objet venant d'une source ferait échouer toute la recherche. */
const bindAll = (params) => Object.fromEntries(Object.entries(params).map(([k, v]) => [k, bindable(v)]));
const bindable = (v) => (v === undefined || v === null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'object' && !Buffer.isBuffer(v) ? JSON.stringify(v) : v);

export function saveOffer(db, offer) {
  // les URL viennent de tiers (API, pages carrière, saisie) : seules les URL http(s) sont conservées
  const o = { ...offer, title: cleanPosting(offer.title), description: cleanPosting(offer.description), url: safeHttpUrl(offer.url), applyUrl: safeHttpUrl(offer.applyUrl), remote: typeof offer.remote === 'boolean' ? (offer.remote ? 'télétravail possible' : null) : offer.remote };
  if (o.raw?.logo) o.raw = { ...o.raw, logo: safeHttpUrl(o.raw.logo) };
  if (o.raw?.origine?.urlOrigine) o.raw = { ...o.raw, origine: { ...o.raw.origine, urlOrigine: safeHttpUrl(o.raw.origine.urlOrigine) } };
  const dup = findDuplicate(db, o);
  if (dup) return { status: 'duplicate', ...dup };
  const insert = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO job_offers (source, source_id, url, url_key, title, company, location, insee, latitude, longitude, contract_type, salary,
           description, skills, experience, remote, published_at, contact_email, apply_url, fingerprint, content_hash, raw, discovered_at)
         VALUES (@source,@source_id,@url,@url_key,@title,@company,@location,@insee,@latitude,@longitude,@contract_type,@salary,
           @description,@skills,@experience,@remote,@published_at,@contact_email,@apply_url,@fingerprint,@content_hash,@raw,@discovered_at)`,
      )
      .run(bindAll({
        source: o.source,
        source_id: o.sourceId ? String(o.sourceId) : null,
        url: o.url ?? null,
        url_key: normalizeUrl(o.url),
        title: o.title,
        company: o.company ?? null,
        location: o.location ?? null,
        insee: o.insee ?? null,
        latitude: o.latitude ?? null,
        longitude: o.longitude ?? null,
        contract_type: o.contractType ?? null,
        salary: o.salary ?? null,
        description: o.description ?? null,
        skills: JSON.stringify(o.skills ?? []),
        experience: o.experience ?? null,
        remote: o.remote ?? null,
        published_at: o.publishedAt ?? null,
        contact_email: o.contactEmail ?? null,
        apply_url: o.applyUrl ?? null,
        fingerprint: fingerprint(o),
        content_hash: contentHash(o),
        raw: o.raw ? JSON.stringify(o.raw) : null,
        discovered_at: now(),
      }));
    const jobId = Number(info.lastInsertRowid);
    const appRes = db.prepare(`INSERT INTO applications (job_id, company, job_title, url, status, created_at, updated_at) VALUES (?,?,?,?, 'DISCOVERED', ?, ?)`).run(jobId, o.company ?? null, o.title, o.url ?? null, now(), now());
    logEvent(db, Number(appRes.lastInsertRowid), 'created', { to: 'DISCOVERED', detail: o.source });
    return jobId;
  });
  try {
    return { status: 'inserted', id: insert() };
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) return { status: 'duplicate', id: findDuplicate(db, o)?.id ?? 0, reason: 'contrainte d’unicité (course)' };
    throw e;
  }
}

export const getOffer = (db, id) => {
  const r = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(id);
  return r ? hydrate(r) : null;
};

export function hydrate(r) {
  return { ...r, skills: safeJson(r.skills, []), score_breakdown: safeJson(r.score_breakdown, null), raw: undefined };
}
export const safeJson = (s, d) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};

/**
 * Complète une offre incomplète (extrait sans le texte complet) avec le texte collé par le candidat.
 * Recalcule les empreintes de dédoublonnage ; remet le score à zéro pour une nouvelle évaluation.
 */
export function completeOffer(db, id, { description, company, location, contract, salary, via }) {
  const row = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(id);
  if (!row) throw new Error('Offre introuvable');
  const next = {
    ...row,
    description: description?.trim() ? cleanPosting(description.trim()) : row.description,
    company: company?.trim() || row.company,
    location: location?.trim() || row.location,
    contract_type: (contract?.trim() || row.contract_type || '').toUpperCase() || null,
    salary: salary?.trim() || row.salary,
  };
  if (!next.description || next.description.length < 40) throw new Error("Collez le texte de l'annonce (40 caractères minimum)");
  const raw = { ...safeJson(row.raw, {}), incomplete: false, snippet: false, ...(via ? { completedVia: via } : { completedByCandidate: true }) };
  const o = { title: next.title, company: next.company, location: next.location, description: next.description };
  try {
    db.prepare('UPDATE job_offers SET description=?, company=?, location=?, contract_type=?, salary=?, fingerprint=?, content_hash=?, raw=?, match_score=NULL, score_breakdown=NULL, why_match=NULL, vigilance=NULL, scored_by=NULL WHERE id=?')
      .run(next.description, next.company, next.location, next.contract_type, next.salary, fingerprint(o), contentHash(o), JSON.stringify(raw), id);
  } catch (e) {
    if (/UNIQUE/.test(String(e.message))) throw new Error('Une offre identique existe déjà (même entreprise, titre et lieu)');
    throw e;
  }
  db.prepare('UPDATE applications SET company = ?, updated_at = ? WHERE job_id = ?').run(next.company, now(), id);
}

const ANON_COMPANY = /non communiqu/i;

/**
 * Fusionne une offre retrouvée par une autre voie (JobSpy, agrégateur…) dans l'offre déjà enregistrée :
 * on garde la meilleure description, on complète entreprise / lieu / contrat / salaire manquants, on mémorise l'autre lien.
 * Ne touche ni au statut ni à l'historique ; remet le score à zéro seulement si la description change.
 * @returns {{merged:boolean, enriched:boolean}}
 */
export function mergeDuplicate(db, id, incoming) {
  const row = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(id);
  if (!row) return { merged: false, enriched: false };
  const raw = safeJson(row.raw, {});
  const inUrl = safeHttpUrl(incoming.url);
  const upd = {};
  const alt = new Set(raw.alternateUrls ?? []);
  for (const u of [inUrl, safeHttpUrl(incoming.applyUrl)]) if (u && u !== row.url && u !== row.apply_url) alt.add(u);
  const urlsChanged = alt.size !== (raw.alternateUrls ?? []).length;
  if (urlsChanged) raw.alternateUrls = [...alt].slice(0, 6);
  const sources = new Set(raw.alsoFoundBy ?? []);
  if (incoming.source && incoming.source !== row.source) sources.add(incoming.source);
  if (sources.size !== (raw.alsoFoundBy ?? []).length) raw.alsoFoundBy = [...sources];

  const inDesc = cleanPosting(String(incoming.description ?? '').trim());
  const curDesc = String(row.description ?? '').trim();
  const inComplete = !incoming.raw?.incomplete && inDesc.length >= 150;
  const curIncomplete = raw.incomplete === true || curDesc.length < 150;
  const richer = inComplete && (curIncomplete || inDesc.length > curDesc.length * 1.5);
  if (richer) {
    upd.description = inDesc;
    raw.incomplete = false;
    raw.snippet = false;
    raw.completedFrom = incoming.source;
    if (incoming.skills?.length) upd.skills = JSON.stringify(incoming.skills);
  }
  if ((!row.company || ANON_COMPANY.test(row.company)) && incoming.company && !ANON_COMPANY.test(incoming.company)) upd.company = incoming.company;
  if (!row.location && incoming.location) upd.location = incoming.location;
  if (!row.contract_type && incoming.contractType) upd.contract_type = incoming.contractType;
  if (!row.salary && incoming.salary) upd.salary = incoming.salary;
  if (!row.apply_url && safeHttpUrl(incoming.applyUrl)) upd.apply_url = safeHttpUrl(incoming.applyUrl);
  if (!row.published_at && incoming.publishedAt) upd.published_at = incoming.publishedAt;

  const touched = Object.keys(upd).length > 0 || urlsChanged || sources.size !== (safeJson(row.raw, {}).alsoFoundBy ?? []).length;
  if (!touched) return { merged: false, enriched: false };
  const next = { ...row, ...upd };
  const o = { title: next.title, company: next.company, location: next.location, description: next.description };
  const cols = { ...upd, raw: JSON.stringify(raw) };
  const sets = (extra = {}) => Object.keys({ ...cols, ...extra }).map((k) => `${k}=@${k}`).join(', ');
  const reset = richer ? ', match_score=NULL, score_breakdown=NULL, why_match=NULL, vigilance=NULL, scored_by=NULL' : '';
  const run = (extra) => db.prepare(`UPDATE job_offers SET ${sets(extra)}${reset} WHERE id=@id`).run({ ...cols, ...extra, id });
  try {
    run({ fingerprint: fingerprint(o), content_hash: contentHash(o) });
  } catch (e) {
    if (!/UNIQUE/.test(String(e.message))) throw e;
    run({}); // l'empreinte recalculée existe déjà ailleurs : on garde l'ancienne
  }
  if (upd.company) db.prepare('UPDATE applications SET company = ?, updated_at = ? WHERE job_id = ?').run(upd.company, now(), id);
  return { merged: true, enriched: richer };
}

/** Condition SQL : CV non archivé (un CV retiré mais déjà utilisé par une candidature envoyée est conservé en base, masqué). */
export const ACTIVE_RESUME_SQL = "COALESCE(json_extract(analysis, '$.archived'), 0) = 0";
