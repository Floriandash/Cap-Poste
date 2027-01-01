import { nb } from '../util/accord.js';
import { createFranceTravailSource } from './francetravail.js';
import { createFranceTravailSiteSource } from './francetravail-site.js';
import { detectJobspy, JOBSPY_SITES } from './jobspy.js';
import { createServicePublicSource } from './service-public.js';
import { createEmploiTerritorialSource } from './emploi-territorial.js';
import { createMakesenseSource } from './makesense.js';
import { BOARDS, createBoardSource, refusalOf } from './boards.js';
import { careerPagesOf } from './career-pages.js';
import { ageDaysFor, cspDomainsFor } from '../search-config.js';

/** Agrégateurs d'offres connectables par clé (terminal et page web partagent ce catalogue). */
export const JOB_APIS = [
  {
    id: 'francetravail', label: 'France Travail', kind: 'Offres publiques en France : site lu directement, ou API si vous avez des identifiants', url: 'https://francetravail.io',
    ready: (c) => Boolean(c.ft.clientId && c.ft.clientSecret), fields: [['FT_CLIENT_ID', 'Client ID'], ['FT_CLIENT_SECRET', 'Client Secret']],
    steps: ['Rien à faire : sans identifiants, les offres sont lues sur le site public.', 'L’API est réservée aux organismes (demande examinée par France Travail) : ne remplissez ces champs que si vous avez déjà des identifiants.'],
  },
];


export const JOBSPY = { id: 'jobspy', label: 'JobSpy (Indeed, HelloWork, LinkedIn, Glassdoor)', kind: 'Bibliothèque libre Python, à installer à part', url: 'https://github.com/speedyapply/JobSpy' };

/** Vue commune (terminal + web) de l'état de JobSpy et de ses options réellement prises en charge par la source. */
export function jobspyState(config, detect = detectJobspy) {
  const cfg = config.search.sources?.jobspy ?? {};
  const detection = detect(config);
  return {
    enabled: cfg.enabled === true, detection, ready: cfg.enabled === true && detection.state === 'ready',
    sites: cfg.sites ?? ['indeed', 'hellowork'], allSites: JOBSPY_SITES,
    resultsWanted: cfg.resultsWanted ?? null, maxQueries: cfg.maxQueries ?? null, delayMs: cfg.delayMs ?? null,
  };
}
/**
 * Agrégateurs de la fonction publique lus en HTML public (pas de clé) : activables à part, avec leur propre âge maximal des offres.
 * `key` = clé de réglage (`sources.<key>`), `create` = fabrique de la source.
 */
export const SCRAPERS = [
  { id: 'servicepublic', key: 'servicepublic', label: 'Choisir le service public', kind: 'Offres publiques : État, hôpitaux, collectivités', url: 'https://choisirleservicepublic.gouv.fr/nos-offres/', create: createServicePublicSource },
  { id: 'emploiterritorial', key: 'emploiterritorial', label: 'Emploi-Territorial', kind: 'Offres des collectivités territoriales', url: 'https://www.emploi-territorial.fr/rechercher', create: createEmploiTerritorialSource },
  { id: 'makesense', key: 'makesense', label: 'Jobs That Make Sense', kind: 'Offres à impact : ESS, associations, entreprises engagées', url: 'https://jobs.makesense.org/fr/jobs', create: (c, o) => createMakesenseSource(c, o) },
  ...BOARDS.map((b) => ({ id: b.id, key: b.id, label: b.label, kind: b.notice ?? (b.about ? `Offres du site : ${b.about}` : 'Offres du site, avec vos métiers comme mots-clés'), url: b.site, create: (c, o) => createBoardSource(b.id, c, o) })),
];

/** Vue commune (terminal + web) d'un scraper : activé ? âge propre ? sinon âge global (en jours). */
export function scraperState(config, id) {
  const sc = SCRAPERS.find((x) => x.id === id);
  const cfg = config.search.sources?.[sc.key] ?? {};
  const view = { ...config.search, sources: config.search.sources };
  return {
    ...sc, create: undefined, enabled: cfg.enabled === true,
    effectiveDays: ageDaysFor(view, sc.key), // affiché seulement pour information ; réglé dans Réglages → Contrats et ancienneté
    domains: sc.key === 'servicepublic' ? cspDomainsFor(view) : null,
  };
}


/** Test réel (lecture seule, 1 page) d'un scraper : rien n'est enregistré. */
export async function probeScraper(rawConfig, id, { fetchImpl, sleep } = {}) {
  const sc = SCRAPERS.find((x) => x.id === id);
  if (!sc) return { ok: false, message: 'agrégateur inconnu' };
  const config = { ...forceOn(rawConfig, sc.key), dataDir: undefined }; // la sonde lit toujours le site (pas le cache du jour)
  config.search.sources[sc.key] = { ...config.search.sources[sc.key], maxPages: 1, maxDetails: 0, maxAgeDays: 30 };
  try {
    const src = sc.create(config, { fetchImpl, sleep });
    // test d'accès : pas de filtre de métier ni de zone (on vérifie que la page se lit et que la mise en page est reconnue)
    const offers = await src.fetch({ ...config.search, relevance: 'broad', location: { ...config.search.location, maxDistanceKm: null, departments: [] }, maxAgeDays: 30, maxAgeHours: undefined }, {});
    if (!offers.length) return { ok: false, message: 'aucune offre lue : la mise en page du site a peut-être changé' };
    const first = offers[0];
    return { ok: true, message: nb`${offers.length} offre(s) lue(s) sur la première page (ex. « ${first.title} », ${first.company})` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

/** Entier positif ou null (= aucune limite ajoutée par ce programme) ; erreur si la saisie n'est pas un entier positif. */
export function limitValue(raw, label) {
  const t = String(raw ?? '').trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${label} : entier positif attendu, ou vide pour ne rien limiter`);
  return n;
}

const forceOn = (config, id) => ({ ...config, search: { ...config.search, sources: { ...config.search.sources, [id]: { ...config.search.sources?.[id], enabled: true } } } });
const probeSearch = (config) => ({ ...config.search, departments: ['92'], locations: [], maxAgeDays: 7, searchKeywords: [config.search.searchKeywords?.[0] ?? 'communication'] });

/** Test réel (lecture seule) d'une source à clé. @returns {Promise<{ok:boolean, message:string}>} */
export async function probeJobApi(rawConfig, id, { fetchImpl } = {}) {
  const config = forceOn(rawConfig, id); // le test fonctionne même si la source est désactivée dans la configuration
  try {
    const src = createFranceTravailSource(config, fetchImpl ? { fetchImpl } : undefined);
    let apiError = null;
    if (src.enabled) {
      try {
        const offers = await src.fetch(probeSearch(config), {});
        return { ok: true, message: nb`${offers.length} offre(s) trouvée(s) par l’API sur 7 jours (dép. 92)` };
      } catch (e) {
        apiError = e.message;
      }
    }
    // sans identifiants (ou API en échec) : une page du site public, sans cache ni lecture des annonces
    const quick = { ...config, dataDir: undefined, search: { ...config.search, sources: { ...config.search.sources, francetravail: { enabled: true, maxPages: 1, maxDetails: 0 } } } };
    const offers = await createFranceTravailSiteSource(quick, fetchImpl ? { fetchImpl } : undefined).fetch(probeSearch(config), {});
    const found = nb`${offers.length} offre(s) trouvée(s)`;
    return apiError ? { ok: true, fallback: true, message: `${apiError.slice(0, 160)}. La recherche passe par le site public : ${found}` } : { ok: true, message: `${found} sur le site public` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

/** Résumé des agrégateurs pour les tableaux de bord (terminal et web). */
export function aggregatorsSummary(config, { detect = detectJobspy } = {}) {
  const items = JOB_APIS.map((a) => ({ id: a.id, label: a.label, kind: a.kind, ready: a.ready(config) || config.search.sources?.[a.id]?.enabled !== false }));
  const js = config.search.sources?.jobspy ?? {};
  const d = js.enabled === true ? detect(config) : { state: 'off' };
  items.push({ id: 'jobspy', label: 'JobSpy', kind: JOBSPY.kind, ready: js.enabled === true && d.state === 'ready', enabled: js.enabled === true, reason: js.enabled === true && d.state !== 'ready' ? d.reason : null });
  for (const sc of SCRAPERS) {
    const st = scraperState(config, sc.id);
    items.push({ id: sc.id, label: sc.label, kind: sc.kind, ready: st.enabled, enabled: st.enabled, reason: st.enabled ? '' : 'désactivé' });
  }
  // flux RSS / Atom déclarés : comptés comme les autres sources (la vérification les affiche)
  const feeds = (config.search.sources?.feeds ?? []).filter((f) => f.enabled !== false);
  items.push({ id: 'feeds', label: 'Flux RSS / Atom', kind: 'Flux que vous déclarez', ready: feeds.length > 0, enabled: feeds.length > 0, reason: feeds.length ? '' : 'aucun flux déclaré' });
  const pages = careerPagesOf(config).filter((p) => p.enabled !== false);
  items.push({ id: 'careers', label: 'Pages carrière d’entreprises', kind: 'Pages que vous ajoutez', ready: pages.length > 0, enabled: pages.length > 0, reason: pages.length ? '' : 'aucune page ajoutée' });
  const connected = items.filter((x) => x.ready);
  return { items, connected: connected.length, total: items.length, names: connected.map((x) => x.label.replace(/ \(.*/, '')) };
}

/** Sites d'emploi (page « Sites d’emploi ») : lus à chaque recherche ; `browser` : lisible aussi dans votre navigateur. */
export function sitesView(config) {
  return SCRAPERS.map((s) => scraperState(config, s.id))
    .map((s) => ({ ...s, browser: Boolean(BOARDS.find((b) => b.id === s.id)?.browser), refused: refusalOf(config, s.id) }));
}
export { JOBSPY_SITES };
