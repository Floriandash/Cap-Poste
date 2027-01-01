import { nb } from '../util/accord.js';
import { createPoliteReader, stripTags, slashDateToIso, htmlToText, sectionText, deadlineOf } from './scrape.js';
import { ageDaysFor } from '../search-config.js';
import { scanList, listFilter, withDetails, afterDetail, PAGE_GUARD } from './scraper-common.js';
import { etFiltersForTargets, unfilteredTargets } from './site-filters.js';
import { createScrapeCache } from './scrape-cache.js';
import path from 'node:path';

/**
 * EMPLOI-TERRITORIAL (emploi-territorial.fr) — lecture des pages de résultats, HTML serveur, sans JavaScript.
 * `/rechercher?page=N` est triée de la plus récente à la plus ancienne : arrêt dès qu'une offre dépasse l'âge maximal
 * (réglage propre à cet agrégateur, sinon l'âge global). Les offres sont dédoublonnées par numéro d'offre.
 * Aucune donnée n'est inventée : un champ absent de la ligne reste vide.
 */
const BASE = 'https://www.emploi-territorial.fr';
export const LIST_URL = `${BASE}/rechercher`;
const ROW_SPLIT = `<label title="Sélectionner l'offre n°`;

/** Extrait les offres d'une page de résultats. */
export function parseListPage(html) {
  const offers = [];
  const seen = new Set();
  for (const row of String(html).split(ROW_SPLIT).slice(1)) {
    const id = row.match(/^([A-Za-z0-9]+)"/)?.[1];
    const href = row.match(/href=['"](\/offre\/[^'"]+)['"]/)?.[1];
    if (!id || !href || seen.has(id)) continue;
    const title = stripTags(row.match(/<a[^>]*lien-details-offre[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '');
    if (!title) continue;
    seen.add(id);
    const collBlock = row.match(/detail-offre-collectivite[\s\S]*?<\/div>/)?.[0] ?? '';
    const company = stripTags(collBlock.match(/<a[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '');
    const dept = stripTags(collBlock.match(/<span class=['"]font-weight-bold text-secondary[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '') || null;
    const contract = stripTags(row.match(/<span class=['"]badge badge-light[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '') || null;
    const filiere = stripTags(row.match(/title=['"]Filière ([^'"]+)['"]/)?.[1] ?? '') || null;
    const cats = [...new Set([...row.matchAll(/title=['"]Emploi de catégorie ([A-C])['"]/g)].map((m) => m[1]))];
    const published = slashDateToIso(row.match(/data-tooltip=['"]publié le (\d{2}\/\d{2}\/\d{4})['"]/)?.[1]);
    const deadline = slashDateToIso(row.match(/data-tooltip=['"]Date limite de candidature le (\d{2}\/\d{2}\/\d{4})['"]/)?.[1]);
    offers.push({
      source: 'emploi-territorial',
      sourceId: id,
      url: `${BASE}${href}`,
      title,
      company: company || 'Employeur non communiqué',
      location: dept,
      publishedAt: published,
      contract,
      description: [filiere && `Filière : ${filiere}`, cats.length && `Catégorie : ${cats.join('/')}`, contract && `Type d'emploi : ${contract}`, deadline && `Date limite de candidature : ${deadline}`].filter(Boolean).join('\n'),
      skills: [],
      raw: { snippet: true, attribution: 'Emploi-Territorial', filiere, categories: cats, deadline, department: dept, incomplete: true },
    });
  }
  return { offers };
}

/** Fiche : sections « Missions / conditions d'exercice » et « Profils recherchés », date limite, lien de candidature cité dans le texte. */
export function parseDetailPage(html) {
  const text = htmlToText(html);
  const stops = ['Profils? recherch', 'Date limite', "Type d.emploi", 'Lieu de travail', 'Si ce poste', 'Pour postuler', 'Postuler'];
  const missions = sectionText(text, "Missions / conditions d.exercice", stops);
  const profile = sectionText(text, 'Profils? recherch', stops);
  if (!missions && !profile) return null;
  const applyUrl = text.match(/https?:\/\/[^\s)"'<>]+/g)?.find((u) => !/emploi-territorial\.fr/.test(u)) ?? null;
  return {
    description: [missions && `Missions :\n${missions}`, profile && `Profil recherché :\n${profile}`].filter(Boolean).join('\n\n'),
    skills: [],
    raw: { incomplete: false, deadline: deadlineOf(text), applyUrl },
  };
}

/**
 * Source « agrégateur » : activée dans Agrégateurs (sources.emploiterritorial.enabled), jamais par défaut.
 * - liste générale du plus récent au plus ancien (le site ne filtre pas fiablement par métier ni par département :
 *   les métiers et la zone se filtrent ensuite localement) ; arrêt à la fenêtre (30 jours par défaut, réglable) ;
 * - la page N du site renvoie les N×20 premières offres : on lit 1, 2, 4, 8… et on dédoublonne par numéro d'offre ;
 * - fiches (description complète) pour les offres retenues, plafonnées.
 */
export function createEmploiTerritorialSource(config, { fetchImpl = fetch, sleep, delayMs = 0, known, knownDetail } = {}) {
  const cfg = config.search.sources?.emploiterritorial ?? {};
  return {
    name: 'emploiterritorial',
    enabled: cfg.enabled === true,
    disabledReason: 'désactivée (Sites d’emploi → Emploi-Territorial)',
    async fetch(search, { log } = {}) {
      const src = 'emploiterritorial';
      const reader = createPoliteReader({ fetchImpl, sleep, delayMs: Math.max(0, Number(cfg.delayMs) || 0), log: (e) => log?.({ source: src, ...e }) }); // aucun délai imposé : robots.txt et les arrêts sur blocage restent appliqués
      const cache = createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
      const deadline = Infinity; // aucun budget de temps : la période d'âge et le métier bornent la lecture
      const view = { ...search, sources: config.search.sources ?? search.sources }; // réglages propres à l'agrégateur
      const days = ageDaysFor(view, src);
      const cutoff = Date.now() - (days * 24 + 24) * 3600_000; // date sans heure : un jour de marge
      const maxPages = Number(cfg.maxPages) > 0 ? Number(cfg.maxPages) : PAGE_GUARD; // maxPages réservé à la sonde « Tester »
      // suite 1, 2, 4, 8… : chaque page contient déjà les précédentes
      const pages = [];
      for (let p = 1; p <= maxPages; p = p === 1 ? 2 : p * 2) pages.push(p);
      // filtres de MÉTIER du site (famille ou métiers précis) : on ne lit que les offres des métiers actifs ; sans filtre, liste générale
      const targets = view.targets ?? search.targets ?? [];
      const filters = etFiltersForTargets(targets);
      // un métier sans filtre sur le site est cherché dans la liste générale
      const plan = [...filters, ...(!filters.length || unfilteredTargets(targets, etFiltersForTargets).length ? [null] : [])];
      const found = [];
      const seenIds = new Set();
      for (const q of plan) {
        const batch = await scanList({
          reader, source: src, log, cutoffMs: cutoff, pages, parse: parseListPage, cache, deadline,
          pageUrl: (page) => {
            const qs = [q, page > 1 ? `page=${page}` : null].filter(Boolean).join('&');
            return qs ? `${LIST_URL}?${qs}` : LIST_URL;
          },
        });
        for (const o of batch) if (!seenIds.has(o.sourceId)) (seenIds.add(o.sourceId), found.push(o));
      }
      const collected = found.filter((o) => {
        const v = listFilter(o, search, cutoff);
        if (!v.ok) log?.({ source: src, offer: o.title, action: 'offer.prefilter', result: `écartée : ${v.reason}` });
        return v.ok;
      });
      log?.({ source: src, action: 'scrape.done', result: nb`${collected.length} offre(s) retenue(s) sur ${found.length} lue(s) (${days} j)` });
      const maxDetails = cfg.maxDetails === undefined ? Infinity : Math.max(0, Number(cfg.maxDetails) || 0); // toutes les offres retenues sont lues (0 réservé à la sonde)
      const detailed = await withDetails(collected, { reader, source: src, max: maxDetails, known: knownDetail ?? known, cache, deadline, parseDetail: parseDetailPage, log: (e) => log?.({ source: src, ...e }) });
      return afterDetail(detailed, search, log, src);
    },
  };
}
