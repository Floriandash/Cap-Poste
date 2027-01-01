import { nb } from '../util/accord.js';
import path from 'node:path';
import { createPoliteReader, jobPostingOf, ScrapeBlockedError } from './scrape.js';
import { mapJobPosting } from './careersite.js';
import { ageDaysFor } from '../search-config.js';
import { listFilter, afterDetail, DETAIL_TTL } from './scraper-common.js';
import { passesRelevance } from '../matching/relevance.js';
import { createScrapeCache } from './scrape-cache.js';

/**
 * JOBS THAT MAKE SENSE (jobs.makesense.org) — offres à impact (ESS, associations, entreprises engagées).
 * Le site publie un plan du site (sitemap-jobs.xml) et chaque fiche contient des données structurées (JSON-LD « JobPosting »).
 * robots.txt autorise la lecture des fiches. Lecture polie :
 *  1. plan du site : offres en français, mises à jour dans la fenêtre d'âge ;
 *  2. préfiltre sur l'intitulé contenu dans l'adresse de la fiche (aucune requête pour les autres offres) ;
 *  3. fiche de chaque offre retenue (titre, employeur, lieu, date de publication, description) ;
 *  4. filtres habituels : âge réel (date de publication), métier, zone.
 */
const BASE = 'https://jobs.makesense.org';
export const SITEMAP_URL = `${BASE}/sitemap-jobs.xml`;

/** Entrées du plan du site : adresse, date de mise à jour, mots de l'adresse (employeur + intitulé). Seules les fiches en français. */
export function parseSitemap(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/)?.[1];
    if (!loc || !/\/fr\/jobs\//.test(loc)) continue;
    const lastmod = m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/)?.[1] ?? null;
    const slug = loc.split('/fr/jobs/')[1] ?? '';
    const id = slug.split('-').pop();
    const words = slug.split('-').slice(0, -1).join(' ');
    out.push({ url: loc, lastmod, id, words });
  }
  return out;
}

/** Fiche → offre (données structurées de la page) ; null si la page n'en contient pas. */
export function parseJobPage(html, url) {
  const jp = jobPostingOf(html);
  if (!jp) return null;
  const o = mapJobPosting(jp, { siteName: 'Jobs That Make Sense', pageUrl: url });
  return { ...o, source: 'makesense', sourceId: o.sourceId ?? url.split('-').pop(), url, raw: { attribution: 'Jobs That Make Sense', applyUrl: o.applyUrl ?? url, incomplete: !o.description } };
}

export function createMakesenseSource(config, { fetchImpl = fetch, sleep, known } = {}) {
  const cfg = config.search.sources?.makesense ?? {};
  return {
    name: 'makesense',
    enabled: cfg.enabled === true,
    disabledReason: 'désactivée (Sites d’emploi → Jobs That Make Sense)',
    async fetch(search, { log } = {}) {
      const src = 'makesense';
      const reader = createPoliteReader({ fetchImpl, sleep, delayMs: Math.max(0, Number(cfg.delayMs) || 0), log: (e) => log?.({ source: src, ...e }) });
      const cache = createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
      const view = { ...search, sources: config.search.sources ?? search.sources };
      const days = ageDaysFor(view, src);
      const cutoff = Date.now() - (days * 24 + 24) * 3600_000; // date sans heure : un jour de marge
      const entries = parseSitemap(await reader.get(SITEMAP_URL));
      // préfiltre : mise à jour dans la fenêtre, et un métier recherché dans l'adresse (employeur + intitulé)
      const recent = entries.filter((e) => !e.lastmod || new Date(e.lastmod).getTime() >= cutoff);
      const candidates = recent.filter((e) => passesRelevance({ title: e.words, description: '' }, search).ok);
      const maxDetails = cfg.maxDetails === undefined ? Infinity : Math.max(3, Number(cfg.maxDetails) || 0); // sonde « Tester » : 3 fiches (la liste seule ne donne pas l'intitulé)
      log?.({ source: src, action: 'scrape.list', result: nb`${entries.length} offre(s) au plan du site, ${recent.length} récente(s), ${candidates.length} pour vos métiers` });
      const offers = [];
      let read = 0;
      for (const e of candidates) {
        if (read >= maxDetails) break;
        if (known?.(e.url)) continue;
        try {
          const hit = cache.get(`detail:${e.url}`, DETAIL_TTL);
          const o = hit !== undefined ? hit : parseJobPage(await reader.get(e.url), e.url);
          if (hit === undefined && o) cache.set(`detail:${e.url}`, o);
          read++;
          if (!o) continue;
          const v = listFilter(o, search, cutoff);
          if (v.ok) offers.push(o);
          else log?.({ source: src, offer: o.title, action: 'offer.prefilter', result: `écartée : ${v.reason}` });
        } catch (error) {
          log?.({ source: src, offer: e.words, action: 'scrape.detail', result: `fiche non lue : ${error.message}` });
          if (error instanceof ScrapeBlockedError) break; // accès refusé par le site : on s'arrête, sans contournement
        }
      }
      log?.({ source: src, action: 'scrape.done', result: nb`${offers.length} offre(s) retenue(s) sur ${read} fiche(s) lue(s) (${days} j)` });
      return afterDetail(offers, search, log, src);
    },
  };
}
