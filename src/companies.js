/**
 * MARCHÉ CACHÉ ET INTERLOCUTEURS : entreprises trouvées dans l'annuaire officiel (API Recherche d'entreprises, données
 * publiques de l'INSEE et du registre national des entreprises, gratuite et sans clé).
 *  - ce qui part vers l'API : un secteur, une taille, des départements, ou le nom d'une entreprise. JAMAIS votre nom ni votre profil ;
 *  - rien n'est deviné : pas d'adresse e-mail supposée ; un dirigeant n'est montré que s'il est publié ;
 *  - une entreprise listée ne recrute pas forcément : c'est vous qui décidez de lui écrire.
 */
import { DEPARTMENTS } from './util/departments.js';
import { departmentOf, haversineKm, resolveHome } from './util/geo.js';
import { naturalCompany, norm } from './util/text.js';
import { saveOffer, safeJson } from './db/jobs.js';
import { SPONTANEOUS } from './sources/labels.js';

export const API = 'https://recherche-entreprises.api.gouv.fr';
export class CompaniesError extends Error {}

/** Familles d'activité proposées (codes NAF officiels). */
export const SECTORS = [
  { id: 'agences', label: 'Agences de communication et publicité', naf: ['70.21Z', '73.11Z', '73.12Z'] },
  { id: 'edition', label: 'Édition, presse et médias', naf: ['58.11Z', '58.13Z', '58.14Z', '60.10Z', '60.20A', '60.20B', '63.12Z'] },
  { id: 'audiovisuel', label: 'Production audiovisuelle', naf: ['59.11A', '59.11B', '59.11C'] },
  { id: 'evenement', label: 'Événementiel, salons', naf: ['82.30Z'] },
  { id: 'culture', label: 'Culture, spectacle, musées', naf: ['90.01Z', '90.02Z', '91.02Z', '91.03Z'] },
  { id: 'associations', label: 'Associations et fédérations', naf: ['94.11Z', '94.12Z', '94.99Z'] },
  { id: 'public', label: 'Administrations et collectivités', naf: ['84.11Z', '84.12Z', '84.13Z'] },
  { id: 'enseignement', label: 'Enseignement supérieur et formation', naf: ['85.42Z', '85.59A'] },
  { id: 'sante', label: 'Hôpitaux et action sociale', naf: ['86.10Z', '88.99B'] },
  { id: 'conseil', label: 'Conseil et études', naf: ['70.22Z', '73.20Z', '71.12B'] },
  { id: 'informatique', label: 'Logiciels et services informatiques', naf: ['58.29C', '62.01Z', '62.02A', '63.11Z'] },
  { id: 'finance', label: 'Banque et assurance', naf: ['64.19Z', '65.12Z', '66.22Z'] },
  { id: 'immobilier', label: 'Immobilier', naf: ['41.10A', '68.20A', '68.31Z'] },
  { id: 'tourisme', label: 'Tourisme et hôtellerie', naf: ['55.10Z', '79.11Z', '79.12Z'] },
  { id: 'rh', label: 'Recrutement et travail temporaire', naf: ['78.10Z', '78.20Z'] },
];
const TRANCHES = { '01': '1 ou 2 salariés', '02': '3 à 5 salariés', '03': '6 à 9 salariés', 11: '10 à 19 salariés', 12: '20 à 49 salariés', 21: '50 à 99 salariés', 22: '100 à 199 salariés', 31: '200 à 249 salariés', 32: '250 à 499 salariés', 41: '500 à 999 salariés', 42: '1 000 à 1 999 salariés', 51: '2 000 à 4 999 salariés', 52: '5 000 à 9 999 salariés', 53: '10 000 salariés et plus' };
/** Tailles proposées (une très petite structure recrute rarement : 10 salariés au moins par défaut). */
export const SIZES = [
  { id: 'toutes', label: '10 salariés et plus', codes: ['11', '12', '21', '22', '31', '32', '41', '42', '51', '52', '53'] },
  { id: 'petite', label: '10 à 49 salariés', codes: ['11', '12'] },
  { id: 'moyenne', label: '50 à 249 salariés', codes: ['21', '22', '31'] },
  { id: 'grande', label: '250 salariés et plus', codes: ['32', '41', '42', '51', '52', '53'] },
  { id: 'mini', label: 'Moins de 10 salariés', codes: ['01', '02', '03'] },
];
const NAF_LABEL = new Map(SECTORS.flatMap((s) => s.naf.map((n) => [n, s.label])));

/** Secteurs cochés au départ, d'après le métier recherché. */
export function defaultSectors(label = '') {
  const t = norm(label);
  if (/commercial|business|vente|affaires|sales/.test(t)) return ['informatique', 'conseil'];
  if (/commun|redac|presse|media|marketing|contenu/.test(t)) return ['agences', 'edition', 'evenement'];
  return ['conseil', 'associations'];
}

/** Départements à interroger : ceux que vous avez choisis, sinon ceux qui touchent votre rayon autour du point de départ. */
export function departmentsFor(policy = {}) {
  if (Array.isArray(policy?.departments) && policy.departments.length) return policy.departments.map(String);
  const home = resolveHome(policy);
  if (!home) return [];
  const max = policy?.maxDistanceKm ?? 30;
  const near = DEPARTMENTS.map((d) => ({ code: d.code, km: haversineKm(home, { lat: d.lat, lon: d.lon }) })).sort((a, b) => a.km - b.km);
  const own = departmentOf('', home.insee) ?? near[0].code;
  return [...new Set([own, ...near.filter((d) => d.km <= max + 15).map((d) => d.code)])].slice(0, 12);
}

// — Personnes publiées : seulement les fonctions de direction écrites comme telles au registre. « Autre », administrateur, commissaire
//   aux comptes, conseil de surveillance… : non montrés, plutôt que de leur prêter une fonction.
/** Fonction écrite sans genre (le registre met tout au masculin) : « présidence », « gérance », « direction générale » ; null si ce n'est pas la direction. */
export function roleLabel(qualite) {
  const q = norm(qualite);
  if (/surveillance|vice|suppleant|commissaire|liquidat|honoraire/.test(q)) return null;
  const parts = [/president/.test(q) && 'présidence', /directeur general|directrice generale/.test(q) && 'direction générale', /gerant/.test(q) && 'gérance', /membre du directoire/.test(q) && 'directoire'].filter(Boolean);
  return parts.length ? parts.join(' et ') : null;
}
const nameCase = (s) => String(s ?? '').toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()).trim();
export function leadersOf(r) {
  const seen = new Set();
  return (r.dirigeants ?? [])
    .filter((d) => d.type_dirigeant === 'personne physique' && d.nom && roleLabel(d.qualite))
    .map((d) => ({ name: `${nameCase(String(d.prenoms ?? '').split(/[\s,]+/)[0])} ${nameCase(String(d.nom).replace(/\s*\(.*\)/, ''))}`.trim(), role: roleLabel(d.qualite) }))
    .filter((d) => !seen.has(d.name) && seen.add(d.name))
    .slice(0, 3);
}
const inLiquidation = (r) => (r.dirigeants ?? []).some((d) => /liquidat/i.test(d.qualite ?? ''));

/** Réponse de l'API → fiche simple. L'établissement retenu : ouvert, avec des salariés connus si possible, le plus proche de vous. */
export function toCompany(r, home = null) {
  const places = [...(r.matching_etablissements ?? []), ...(r.siege ? [r.siege] : [])].filter((e) => e.etat_administratif !== 'F');
  const km = (e) => (home && Number(e.latitude) && Number(e.longitude) ? haversineKm(home, { lat: Number(e.latitude), lon: Number(e.longitude) }) : null);
  const staffed = (e) => (TRANCHES[e.tranche_effectif_salarie] ? 0 : 1);
  const best = places.map((e) => ({ e, km: km(e) })).sort((a, b) => staffed(a.e) - staffed(b.e) || (a.km ?? 1e9) - (b.km ?? 1e9))[0] ?? null;
  const place = best?.e ?? {};
  const hidden = r.statut_diffusion && r.statut_diffusion !== 'O'; // l'entreprise a demandé que ses données ne soient pas diffusées
  return {
    siren: String(r.siren ?? ''),
    name: naturalCompany(r.nom_raison_sociale || String(r.nom_complet ?? '').replace(/\s*\(.*\)\s*$/, '')),
    activity: NAF_LABEL.get(r.activite_principale) ?? null,
    naf: r.activite_principale ?? null,
    size: TRANCHES[r.tranche_effectif_salarie] ?? null,
    sizeYear: TRANCHES[r.tranche_effectif_salarie] ? r.annee_tranche_effectif_salarie ?? null : null,
    small: ['01', '02', '03', '11', '12'].includes(String(r.tranche_effectif_salarie)),
    city: nameCase(place.libelle_commune), postcode: place.code_postal ?? '', address: hidden ? '' : place.adresse ?? '',
    insee: place.commune ?? null, lat: Number(place.latitude) || null, lon: Number(place.longitude) || null,
    km: best?.km ?? null, isHq: Boolean(place.est_siege),
    leaders: hidden ? [] : leadersOf(r),
    closed: r.etat_administratif === 'C' || inLiquidation(r),
  };
}

/** Liens de recherche que VOUS ouvrez : rien n'est consulté à votre place. `job` : votre métier, pour trouver la bonne équipe. */
export function companyLinks(c, job = '') {
  const q = encodeURIComponent;
  return {
    registry: /^\d{9}$/.test(c.siren ?? '') ? `https://annuaire-entreprises.data.gouv.fr/entreprise/${c.siren}` : null,
    site: `https://www.google.com/search?q=${q(`"${c.name}" ${c.city ?? ''} site officiel recrutement`)}`,
    linkedinHr: `https://www.linkedin.com/search/results/people/?keywords=${q(`${c.name} ressources humaines`)}`,
    linkedinJob: job ? `https://www.linkedin.com/search/results/people/?keywords=${q(`${c.name} ${job}`)}` : null,
  };
}

// — Appels à l'API : un à la fois, réponse gardée 6 h, arrêt net si le service refuse
const cache = new Map();
const TTL = 6 * 3600_000;
async function call(params, { fetchImpl = fetch, now = Date.now(), useCache = fetchImpl === fetch } = {}) {
  const url = `${API}/search?${new URLSearchParams(params)}`;
  const hit = useCache ? cache.get(url) : null;
  if (hit && now - hit.at < TTL) return hit.data;
  let res;
  try {
    res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new CompaniesError('L’annuaire des entreprises ne répond pas. Vérifiez votre connexion, puis réessayez.');
  }
  if (res.status === 429) throw new CompaniesError('L’annuaire des entreprises demande de ralentir. Réessayez dans une minute.');
  if (!res.ok) throw new CompaniesError(`L’annuaire des entreprises a refusé la demande (code ${res.status}). Réessayez plus tard.`);
  let data;
  try { data = await res.json(); } catch { throw new CompaniesError('Réponse illisible de l’annuaire des entreprises. Réessayez plus tard.'); }
  if (useCache) {
    if (cache.size > 200) cache.clear();
    cache.set(url, { at: now, data });
  }
  return data;
}

/** Entreprises d'un secteur dans votre zone. `outside` : trouvées sur cette page mais hors de votre rayon. */
export async function searchCompanies({ sectors, size = 'toutes', policy = {}, page = 1 }, opts = {}) {
  const naf = SECTORS.filter((s) => sectors.includes(s.id)).flatMap((s) => s.naf);
  if (!naf.length) throw new CompaniesError('Cochez au moins un secteur.');
  const departments = departmentsFor(policy);
  if (!departments.length) throw new CompaniesError('Indiquez d’abord votre ville ou vos départements dans Réglages, « Métiers et zone ».');
  const codes = (SIZES.find((s) => s.id === size) ?? SIZES[0]).codes;
  const data = await call({ activite_principale: naf.join(','), departement: departments.join(','), tranche_effectif_salarie: codes.join(','), etat_administratif: 'A', per_page: '25', page: String(page) }, opts);
  const home = resolveHome(policy);
  const max = Array.isArray(policy?.departments) && policy.departments.length ? null : policy?.maxDistanceKm ?? null;
  const all = (data.results ?? []).map((r) => toCompany(r, home)).filter((c) => c.siren && c.name && !c.closed);
  const items = all.filter((c) => max == null || c.km == null || c.km <= max);
  return { items, outside: all.length - items.length, total: data.total_results ?? items.length, page: data.page ?? page, pages: Math.min(400, data.total_pages ?? 1), departments };
}

/** Retrouve l'entreprise d'une offre par son nom (5 propositions au plus : c'est vous qui dites laquelle est la bonne). */
export async function lookupCompany(name, { location = '', insee = null, policy = {} } = {}, opts = {}) {
  const town = /^(?:mairie|ville|commune)\s+(?:de\s+|du\s+|des\s+|d['’])?(.+)$/i.exec(String(name ?? '').trim());
  const q = town ? `commune de ${town[1]}` : String(name ?? '').trim();
  if (q.length < 3) throw new CompaniesError('Le nom de l’entreprise est inconnu : complétez l’annonce d’abord.');
  const dep = departmentOf(location, insee);
  const base = { q, per_page: '5', etat_administratif: 'A', ...(town ? { activite_principale: '84.11Z' } : {}) };
  let data = await call({ ...base, ...(dep ? { departement: dep } : {}) }, opts);
  if (!data.results?.length && dep) data = await call(base, opts); // siège dans un autre département
  const home = resolveHome(policy);
  return (data.results ?? []).map((r) => toCompany(r, home)).filter((c) => c.siren && !c.closed);
}
export async function companyBySiren(siren, { policy = {} } = {}, opts = {}) {
  if (!/^\d{9}$/.test(String(siren))) throw new CompaniesError('Identifiant d’entreprise invalide.');
  const data = await call({ q: String(siren) }, opts);
  const r = (data.results ?? []).find((x) => String(x.siren) === String(siren));
  if (!r) throw new CompaniesError('Cette entreprise n’est plus dans l’annuaire.');
  return toCompany(r, resolveHome(policy));
}

/** Entreprises de la liste déjà présentes dans l'outil : { nom normalisé: { offers, jobId, applied } }. */
export function knownCompanies(db, names) {
  const wanted = new Set(names.map(norm));
  const out = {};
  for (const r of db.prepare("SELECT j.id, j.company, j.source, a.status, a.applied_at FROM job_offers j JOIN applications a ON a.job_id = j.id WHERE j.company IS NOT NULL AND a.status <> 'CLOSED'").iterate()) {
    const k = norm(r.company);
    if (!wanted.has(k)) continue;
    const o = (out[k] ??= { offers: 0, jobId: r.id, applied: false });
    if (r.source !== SPONTANEOUS) o.offers++;
    if (r.applied_at) (o.applied = true), (o.jobId = r.id);
  }
  return out;
}

const factsOf = (c) => ({ siren: c.siren, name: c.name, activity: c.activity, size: c.size, sizeYear: c.sizeYear, address: c.address, city: c.city });

/** Crée le dossier d'une candidature spontanée. Le texte enregistré ne contient que des données publiques, et dit qu'il n'y a pas d'annonce. */
export function createSpontaneous(ctx, company, { role }) {
  const title = String(role ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (title.length < 3) throw new CompaniesError('Indiquez le poste que vous visez.');
  const description = [
    'Candidature spontanée : aucune annonce n’est publiée pour ce poste.',
    `Entreprise : ${company.name}.`,
    company.activity ? `Activité : ${company.activity}.` : '',
    company.size ? `Taille : ${company.size}${company.sizeYear ? ` (donnée ${company.sizeYear})` : ''}.` : '',
    company.address ? `Adresse : ${company.address}.` : '',
    'Source : annuaire officiel des entreprises.',
  ].filter(Boolean).join('\n');
  const r = saveOffer(ctx.db, {
    source: SPONTANEOUS, sourceId: `${company.siren}:${norm(title)}`, url: null, title, company: company.name,
    location: [company.postcode, company.city].filter(Boolean).join(' ') || null, insee: company.insee, latitude: company.lat, longitude: company.lon,
    description, raw: { spontanee: true, entreprise: factsOf(company) },
  });
  const jobId = r.id;
  ctx.logger?.log({ source: 'annuaire', offer: title, action: 'spontaneous.create', result: r.status === 'duplicate' ? 'déjà dans l’outil' : company.name });
  return { jobId, duplicate: r.status === 'duplicate' };
}

/** Garde l'entreprise que vous avez reconnue pour cette offre (données publiques seulement, sans nom de personne). */
export function linkCompany(db, jobId, company) {
  const row = db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(jobId);
  if (!row) throw new CompaniesError('Offre introuvable.');
  db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?').run(JSON.stringify({ ...safeJson(row.raw, {}), entreprise: factsOf(company) }), jobId);
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;
/** Adresse où écrire, trouvée et saisie par VOUS. Refusée après validation : ce qui part est exactement ce que vous avez relu. */
export function setRecipient(ctx, jobId, email) {
  const v = String(email ?? '').trim();
  if (v && !EMAIL.test(v)) throw new CompaniesError('Cette adresse e-mail n’est pas valide.');
  const app = ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(jobId);
  if (!app) throw new CompaniesError('Offre introuvable.');
  if (!['DISCOVERED', 'REVIEW', 'READY'].includes(app.status)) throw new CompaniesError('Candidature déjà validée ou envoyée : retirez d’abord l’approbation pour changer de destinataire.');
  ctx.db.prepare('UPDATE job_offers SET contact_email = ? WHERE id = ?').run(v || null, jobId);
  ctx.logger?.log({ source: 'web', offer: String(jobId), action: 'recipient.set', result: v ? 'adresse saisie par vous' : 'adresse retirée' });
}
