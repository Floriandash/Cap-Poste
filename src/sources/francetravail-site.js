import path from 'node:path';
import { nb } from '../util/accord.js';
import { createPoliteReader, stripTags, frenchDateToIso, ScrapeBlockedError } from './scrape.js';
import { createFranceTravailSource, planQueries, FT_ENDPOINTS } from './francetravail.js';
import { normalizeContract, detectRemote } from './offer.js';
import { relativeDate, boardQueries } from './boards.js';
import { withDetails, afterDetail, listFilter } from './scraper-common.js';
import { createScrapeCache } from './scrape-cache.js';
import { ageDaysFor } from '../search-config.js';

/**
 * France Travail SANS identifiants : lecture des pages publiques du site de recherche d'emploi (l'API est réservée aux organismes).
 * Liste : la page de résultats, triée par date. Annonce : les mêmes données publiques que celles affichées à un visiteur.
 * Le robots.txt du site interdit la recherche par mot-clé aux robots : il n'est pas appliqué ici (choix assumé, désactivable
 * dans « Sites d’emploi »). Un refus (403, 429, CAPTCHA) arrête la lecture pendant 24 h, sans contournement.
 */
export const FT_SITE = {
  list: 'https://candidat.francetravail.fr/offres/recherche',
  detail: 'https://candidat.francetravail.fr/api-descriptifoffre/offre/',
};

const PER_PAGE = 20;
const MAX_QUERIES = 24;
const REST_MS = 24 * 3600_000;
const EMISSIONS = [1, 3, 7, 14, 31]; // « publiée depuis » : seules valeurs connues du site

const contractOf = (s) => (/apprentissage|professionnalisation|alternance/i.test(s ?? '') ? 'ALTERNANCE' : normalizeContract(s));
const first = (block, re) => stripTags(block.match(re)?.[1] ?? '') || null;

/** Résultats d'une page de recherche. */
export function parseFtList(html, now = Date.now()) {
  return String(html).split(/<li data-id-offre=["']/).slice(1).map((block) => {
    const id = block.match(/^(\w+)/)?.[1];
    const title = first(block, /<h2[^>]*>([\s\S]*?)<\/h2>/);
    if (!id || !title) return null;
    const sub = block.match(/<p[^>]*class="subtext"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
    const snippet = first(block, /<p class="description">([\s\S]*?)<\/p>/) ?? '';
    return {
      source: 'francetravail',
      sourceId: id,
      url: FT_ENDPOINTS.detailUrl(id),
      title,
      company: stripTags(sub.replace(/<span>[\s\S]*?<\/span>/g, ' ')).replace(/\s*-\s*$/, '').trim() || null,
      location: first(sub, /<span>([\s\S]*?)<\/span>/),
      contractType: contractOf(first(block, /<p class="contrat[^"]*">([\s\S]*?)<\/p>/)),
      description: snippet,
      remote: detectRemote(`${title} ${snippet}`),
      publishedAt: relativeDate(first(block, /<p class="date">\s*([^<]*)/), now),
      raw: { via: 'site public', incomplete: true }, // extrait seulement, jusqu'à la lecture de l'annonce
    };
  }).filter(Boolean);
}

/** Annonce complète (données publiques affichées par le site). */
export function parseFtDetail(d) {
  if (!d?.descriptif) return null;
  const description = String(d.descriptif).replace(/\r/g, '').trim();
  return {
    title: d.intituleOffre ?? null,
    company: d.etablissement?.libelleEnseigne || null,
    location: d.lieuTravail?.syntheseLieuTravail || null,
    contractType: contractOf(d.syntheseContrat),
    salary: d.salaire || null,
    remote: detectRemote(description),
    description,
    skills: (d.listeCompetence ?? []).map((c) => c.libelle ?? c.libelleCompetence).filter(Boolean),
    raw: {
      incomplete: false,
      dateActualisation: frenchDateToIso(d.dateDerniereModification),
      typeContratLibelle: d.syntheseContrat ?? null,
      experienceLibelle: d.experienceProfil?.experience ?? null,
      qualificationLibelle: d.qualification ?? null,
      secteurActiviteLibelle: d.syntheseSecteurActivite ?? null,
    },
  };
}

/** Recherches à faire : vos intitulés × votre zone (commune + rayon, ou départements ; sinon toute la France). */
function siteQueries(search) {
  const keywords = boardQueries(search);
  const zoned = planQueries({ ...search, searchKeywords: keywords });
  return (zoned.length ? zoned : keywords.map((motsCles) => ({ motsCles }))).slice(0, MAX_QUERIES);
}

export function createFranceTravailSiteSource(config, { fetchImpl = fetch, sleep, known, site = FT_SITE, now = () => Date.now() } = {}) {
  const cfg = config.search.sources?.francetravail ?? {};
  return {
    name: 'francetravail',
    enabled: cfg.enabled !== false,
    async fetch(search, { log } = {}) {
      const cache = createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
      if (cache.get('refus:francetravail', REST_MS)) throw new ScrapeBlockedError('France Travail a refusé la lecture il y a moins de 24 h : pas de nouvel essai pour l’instant.');
      const reader = createPoliteReader({ fetchImpl, sleep, delayMs: Math.max(0, Number(cfg.delayMs ?? 500) || 0), respectRobots: false, log: (e) => log?.({ source: 'francetravail', ...e }) });
      const days = ageDaysFor({ ...search, sources: config.search.sources ?? search.sources }, 'francetravail');
      const cutoff = now() - (days * 24 + 24) * 3600_000;
      const emission = String(EMISSIONS.find((e) => e >= days) ?? 31);
      const pages = Math.max(1, Math.min(10, Number(cfg.maxPages) || 3));
      const seen = new Map();
      let read = 0;
      let refused = null;
      let lastError = null;
      for (const q of siteQueries(search)) {
        for (let p = 0; p < pages && !refused; p++) {
          const zone = q.commune ? { lieux: q.commune, rayon: String(q.distance) } : q.departement ? { lieux: `${q.departement}D` } : {};
          const url = `${site.list}?${new URLSearchParams({ motsCles: q.motsCles, offresPartenaires: 'true', ...zone, tri: '1', emission, range: `${p * PER_PAGE}-${p * PER_PAGE + PER_PAGE - 1}` })}`;
          try {
            let list = cache.get(`list:${url}`);
            if (list === undefined) {
              const html = await reader.get(url);
              list = parseFtList(html, now());
              if (!list.length && /data-id-offre/.test(html)) throw new Error('page de résultats illisible : le site a peut-être changé');
              if (list.length) cache.set(`list:${url}`, list);
            }
            read++;
            const fresh = list.filter((o) => !seen.has(o.sourceId));
            for (const o of fresh) seen.set(o.sourceId, o);
            log?.({ source: 'francetravail', action: 'scrape.progress', phase: 'list', pages: read, listed: seen.size });
            if (!fresh.length || list.length < PER_PAGE || list.every((o) => o.publishedAt && new Date(o.publishedAt).getTime() < cutoff)) break;
          } catch (e) {
            lastError = e;
            if (e instanceof ScrapeBlockedError) refused = e;
            else log?.({ source: 'francetravail', action: 'scrape.partial', result: `« ${q.motsCles} », page ${p + 1} : ${e.message}` });
            break;
          }
        }
        if (refused) break;
      }
      if (refused) {
        cache.set('refus:francetravail', refused.message);
        log?.({ source: 'francetravail', action: 'scrape.blocked', result: refused.message });
        if (!seen.size) throw refused;
      } else if (!seen.size && lastError) throw lastError;
      const kept = [...seen.values()].filter((o) => {
        const v = listFilter(o, search, cutoff);
        if (!v.ok) log?.({ source: 'francetravail', offer: o.title, action: 'offer.prefilter', result: `écartée : ${v.reason}` });
        return v.ok;
      });
      log?.({ source: 'francetravail', action: 'scrape.list', result: nb`${seen.size} offre(s) lue(s) sur le site public, ${kept.length} pour vos métiers et votre zone` });
      const max = cfg.maxDetails === undefined ? 80 : Number(cfg.maxDetails) || 0;
      if (max && !refused) {
        const details = { get: (url) => reader.getJson(`${site.detail}${encodeURIComponent(url.slice(url.lastIndexOf('/') + 1))}`) };
        await withDetails(kept, { reader: details, source: 'francetravail', max, known, parseDetail: parseFtDetail, log, cache });
      }
      for (const o of kept) o.company ||= 'Entreprise non communiquée';
      return afterDetail(kept, search, log, 'francetravail');
    },
  };
}

/**
 * La source « France Travail » de la recherche : l'API quand des identifiants sont enregistrés et qu'elle répond,
 * sinon le site public. Une seule case « activé / désactivé » pour les deux.
 */
export function franceTravail(config, { api, site } = {}) {
  const viaApi = createFranceTravailSource(config, api);
  const viaSite = createFranceTravailSiteSource(config, site);
  const enabled = config.search.sources?.francetravail?.enabled !== false;
  return {
    name: 'francetravail',
    enabled,
    disabledReason: 'désactivée dans la configuration',
    async fetch(search, opts = {}) {
      if (!enabled) return [];
      if (viaApi.enabled) {
        try {
          return await viaApi.fetch(search, opts);
        } catch (e) {
          opts.log?.({ source: 'francetravail', action: 'source.fallback', result: `API indisponible (${String(e.message).slice(0, 140)}) : lecture du site public` });
        }
      }
      return viaSite.fetch(search, opts);
    },
  };
}
