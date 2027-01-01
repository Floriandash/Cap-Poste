import { normalizeContract, detectRemote, EMAIL_RE } from './offer.js';
import { htmlToText } from '../util/text.js';
import { resolveHome } from '../util/geo.js';

/**
 * Source officielle : API « Offres d'emploi v2 » de France Travail (https://francetravail.io).
 *
 * Faits vérifiés (voir docs/SOURCES.md) :
 *  - authentification OAuth2 « client credentials » (endpoint testé : répond 400 invalid_client sans identifiants valides) ;
 *  - recherche : GET /partenaire/offresdemploi/v2/offres/search (401 sans jeton) ;
 *  - pagination par `range=debut-fin` (150 résultats max par page, 1 150 max par requête), total dans l'en-tête Content-Range ;
 *  - limite publiée : 10 appels / seconde ;
 *  - AUCUN endpoint de dépôt de candidature n'est documenté : l'agent récupère donc seulement l'offre,
 *    l'URL d'origine et, si l'offre le publie, l'URL / le courriel de postulation.
 */
export const FT_ENDPOINTS = {
  token: 'https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire',
  search: 'https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search',
  detailUrl: (id) => `https://candidat.francetravail.fr/offres/recherche/detail/${id}`,
};

const PAGE = 150;
const MAX_OFFSET = 1000; // le premier indice de `range` ne peut pas dépasser 1000
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export class FranceTravailError extends Error {
  constructor(msg, status) {
    super(msg);
    this.status = status;
  }
}

/** Convertit une offre brute de l'API en offre normalisée. */
export function mapFtOffer(r, endpoints = FT_ENDPOINTS) {
  const contact = r.contact ?? {};
  const textContact = [contact.courriel, contact.coordonnees1, contact.coordonnees2, contact.coordonnees3, contact.commentaire].filter(Boolean).join(' ');
  const email = (contact.courriel && EMAIL_RE.test(contact.courriel) ? contact.courriel.match(EMAIL_RE)[0] : null) ?? (textContact.match(EMAIL_RE) || [])[0] ?? null;
  const description = htmlToText(r.description ?? '');
  const salary = [r.salaire?.libelle, r.salaire?.complement1, r.salaire?.complement2, r.salaire?.commentaire].filter(Boolean).join(' · ') || null;
  const experience = [r.experienceLibelle, r.experienceExige === 'D' ? 'débutant accepté' : r.experienceExige === 'E' ? 'exigée' : null].filter(Boolean).join(' · ') || null;
  const lieu = r.lieuTravail ?? {};
  return {
    source: 'francetravail',
    sourceId: r.id,
    url: r.origineOffre?.urlOrigine || endpoints.detailUrl(r.id),
    title: r.intitule,
    company: r.entreprise?.nom || 'Entreprise non communiquée',
    location: lieu.libelle || lieu.commune || null,
    insee: lieu.commune && /^\d{5}$/.test(lieu.commune) ? lieu.commune : null,
    latitude: typeof lieu.latitude === 'number' ? lieu.latitude : null,
    longitude: typeof lieu.longitude === 'number' ? lieu.longitude : null,
    contractType: normalizeContract(r.typeContrat) ?? normalizeContract(r.typeContratLibelle),
    salary,
    description,
    skills: (r.competences ?? []).map((c) => c.libelle).filter(Boolean),
    experience,
    remote: detectRemote(`${description} ${r.complementExercice ?? ''} ${r.conditionExercice ?? ''}`),
    publishedAt: r.dateCreation ?? null,
    contactEmail: email,
    applyUrl: contact.urlPostulation || null,
    raw: {
      // conservé pour respecter la licence de réutilisation : logo, source, date d'actualisation
      dateActualisation: r.dateActualisation,
      logo: r.entreprise?.logo ?? null,
      entrepriseUrl: r.entreprise?.url ?? null,
      origine: r.origineOffre ?? null,
      romeLibelle: r.romeLibelle ?? null,
      typeContratLibelle: r.typeContratLibelle ?? null,
      qualificationLibelle: r.qualificationLibelle ?? null,
      secteurActiviteLibelle: r.secteurActiviteLibelle ?? null,
      offresManqueCandidats: r.offresManqueCandidats ?? null,
      nombrePostes: r.nombrePostes ?? null,
    },
  };
}

/** Requêtes à émettre : mots-clés × zones (départements du config), contrat CDI/CDD. */
export function planQueries(search) {
  // distance maximale + point de départ connu → recherche par rayon (API : commune + distance en km)
  const home = resolveHome(search.location);
  // départements choisis : une requête par département (le filtre fin de lieu est appliqué ensuite, localement)
  const chosen = search.location?.departments ?? [];
  if (chosen.length) {
    const queries = [];
    for (const motsCles of search.searchKeywords) for (const departement of chosen) queries.push({ motsCles, departement });
    return queries;
  }
  if (search.location?.maxDistanceKm && home?.insee && /^\d{5}$/.test(home.insee)) {
    return search.searchKeywords.map((motsCles) => ({ motsCles, commune: home.insee, distance: search.location.maxDistanceKm }));
  }
  const deps = new Set(search.departments ?? []);
  for (const l of search.locations ?? []) if (/^\d{5}$/.test(l.insee) && l.insee !== '75056') deps.add(l.insee.slice(0, 2));
  if ((search.locations ?? []).some((l) => l.insee === '75056')) deps.add('75'); // Paris : on passe par le département
  const queries = [];
  for (const motsCles of search.searchKeywords) for (const departement of deps) queries.push({ motsCles, departement });
  return queries;
}

export function createFranceTravailSource(config, { fetchImpl = fetch, endpoints = FT_ENDPOINTS, sleep = sleepDefault, now = () => new Date() } = {}) {
  const { clientId, clientSecret } = config.ft;
  const enabled = Boolean(clientId && clientSecret);
  let token = null;
  let tokenExp = 0;
  let lastCall = 0;

  async function throttle() {
    const wait = 150 - (Date.now() - lastCall); // ≈ 6 appels/s, sous la limite de 10/s
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
  }

  async function getToken() {
    if (token && Date.now() < tokenExp - 30_000) return token;
    for (const scope of ['api_offresdemploiv2 o2dsoffre', 'api_offresdemploiv2']) {
      const res = await fetchImpl(endpoints.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.access_token) {
        token = body.access_token;
        tokenExp = Date.now() + (body.expires_in ?? 1400) * 1000;
        return token;
      }
      if (body.error !== 'invalid_scope') throw new FranceTravailError(`Authentification France Travail refusée : ${body.error_description || body.error || res.status}`, res.status);
    }
    throw new FranceTravailError('Authentification France Travail : scope refusé', 400);
  }

  async function call(params, attempt = 0) {
    await throttle();
    const url = `${endpoints.search}?${new URLSearchParams(params)}`;
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${await getToken()}`, Accept: 'application/json' } });
    if (res.status === 204) return { results: [], total: 0 };
    if (res.status === 429 && attempt < 3) {
      await sleep(Number(res.headers.get('retry-after') ?? 2) * 1000);
      return call(params, attempt + 1);
    }
    if (res.status === 401 && attempt < 1) {
      token = null;
      return call(params, attempt + 1);
    }
    // 404 : l'adresse de recherche a disparu côté France Travail (le jeton, lui, a été accepté)
    if (res.status === 404) throw new FranceTravailError('L’API ne répond pas (adresse introuvable chez France Travail : vos identifiants ne sont pas en cause)', 404);
    if (!res.ok && res.status !== 206) throw new FranceTravailError(`France Travail ${res.status} : ${(await res.text().catch(() => '')).slice(0, 200)}`, res.status);
    const body = await res.json();
    const m = String(res.headers.get('content-range') ?? '').match(/\/(\d+)\s*$/);
    return { results: body.resultats ?? [], total: m ? Number(m[1]) : (body.resultats ?? []).length };
  }

  /** Parcourt toutes les pages d'une requête (jusqu'à la limite de l'API). */
  async function searchAll(base, { log } = {}) {
    const out = [];
    for (let offset = 0; offset <= MAX_OFFSET; offset += PAGE) {
      const { results, total } = await call({ ...base, range: `${offset}-${Math.min(offset + PAGE - 1, 1149)}` });
      out.push(...results);
      if (results.length < PAGE || out.length >= total) break;
      if (offset + PAGE > MAX_OFFSET) log?.({ action: 'search.limit', result: `plafond de 1150 résultats atteint pour « ${base.motsCles} » (${base.departement})` });
    }
    return out;
  }

  return {
    name: 'francetravail',
    enabled,
    async fetch(search, { log } = {}) {
      if (!enabled) {
        log?.({ source: 'francetravail', action: 'source.skip', result: 'FT_CLIENT_ID / FT_CLIENT_SECRET non configurés' });
        return [];
      }
      const minDate = new Date(now().getTime() - (search.maxAgeHours ?? (search.maxAgeDays ?? 14) * 24) * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z');
      const maxDate = now().toISOString().replace(/\.\d+Z$/, 'Z');
      const all = new Map();
      for (const q of planQueries(search)) {
        const base = { motsCles: q.motsCles, ...(q.commune ? { commune: q.commune, distance: q.distance } : { departement: q.departement }), minCreationDate: minDate, maxCreationDate: maxDate };
        let rows;
        try {
          rows = await searchAll(base, { log });
        } catch (e) {
          if (e.status === 400) {
            // le type de contrat n'est PAS envoyé à France Travail (il refusait « CDI,CDD ») : le filtrage se fait localement (acceptOffer)
            const { typeContrat, minCreationDate, maxCreationDate, ...minimal } = base;
            log?.({ source: 'francetravail', action: 'search.retry', result: `400 sur ${JSON.stringify(q)} — nouvel essai sans filtres facultatifs`, error: e });
            rows = await searchAll(minimal, { log });
          } else throw e;
        }
        log?.({ source: 'francetravail', action: 'search.query', result: `${rows.length} offres pour « ${q.motsCles} » (${q.commune ? `${q.distance} km autour de ${q.commune}` : `dép. ${q.departement}`})` });
        for (const r of rows) all.set(r.id, r);
      }
      return [...all.values()].map((r) => mapFtOffer(r, endpoints));
    },
  };
}
