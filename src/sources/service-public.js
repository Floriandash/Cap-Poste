import { nb } from '../util/accord.js';
import { createPoliteReader, decodeEntities, stripTags, frenchDateToIso, slashDateToIso, jobPostingOf, htmlToText, deadlineOf } from './scrape.js';
import { ageDaysFor, cspDomainsFor } from '../search-config.js';
import { cspDomainsForTargets, unfilteredTargets } from './site-filters.js';
import { scanList, listFilter, withDetails, afterDetail, PAGE_GUARD } from './scraper-common.js';
import { EMAIL_RE } from './offer.js';
import { createScrapeCache } from './scrape-cache.js';
import path from 'node:path';

/**
 * CHOISIR LE SERVICE PUBLIC (choisirleservicepublic.gouv.fr) — lecture des pages de liste, HTML serveur, sans JavaScript.
 * La liste `/nos-offres/` est triée de la plus récente à la plus ancienne : on s'arrête dès qu'une offre dépasse l'âge maximal
 * (réglage propre à cet agrégateur, sinon l'âge global). Une page ≈ 190 Ko compressés, 20 offres.
 * Aucune donnée n'est inventée : un champ absent de la carte reste vide.
 */
const BASE = 'https://choisirleservicepublic.gouv.fr';
export const LIST_URL = `${BASE}/nos-offres/`;

const CARD_SPLIT = '<li class="fr-col-12 item">';

/**
 * Identifiant source : la référence en fin d'adresse (`…-reference-O085260611001261`, `…-reference-2026-2434043`,
 * `…-reference-MEF_2026-33161` ou `…-reference-MINT_BA075ACB-127535` : le trait de soulignement est accepté).
 */
export function refOf(url) {
  const m = String(url).match(/-reference-([A-Za-z0-9_-]+?)\/?$/);
  return m ? m[1] : null;
}

/**
 * Extrait les offres d'une page de liste.
 * @returns {{ total: number|null, offers: object[] }}
 */
export function parseListPage(html) {
  const total = Number(String(html).match(/<span class="number">(\d+)<\/span>\s*offres/)?.[1]) || null;
  const offers = [];
  for (const card of String(html).split(CARD_SPLIT).slice(1)) {
    const link = card.match(/href="(https:\/\/choisirleservicepublic\.gouv\.fr\/offre-emploi\/[^"]+)"/)?.[1];
    if (!link) continue;
    const title = stripTags(card.match(/<h3 class="fr-card__title">([\s\S]*?)<\/h3>/)?.[1] ?? '');
    if (!title) continue;
    const field = (label) => stripTags(card.match(new RegExp(`<span class="sr-only">${label}\\s*:?\\s*</span>([\\s\\S]*?)</li>`))?.[1] ?? '');
    const place = field('Localisation');
    const dept = place.match(/\(((?:\d{2,3})|2[AB])\)\s*$/)?.[1] ?? null;
    const placeName = place.replace(/\s*\(((?:\d{2,3})|2[AB])\)\s*$/, '').trim();
    const domain = stripTags(card.match(/<p\s[^>]*class="fr-tag[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '') || null;
    const since = card.match(/En ligne depuis le ([^<]+)/)?.[1];
    // sans référence reconnue, l'adresse de l'offre sert d'identifiant : sinon toutes ces offres partagent « null » et se suppriment entre elles
    const ref = refOf(link) ?? link;
    offers.push({
      source: 'service-public',
      sourceId: ref,
      url: link,
      title,
      company: field('Employeur') || 'Employeur non communiqué',
      location: placeName ? (dept ? `${placeName} (${dept})` : placeName) : null,
      publishedAt: frenchDateToIso(since),
      description: [domain && `Domaine : ${domain}`, field('Fonction publique') && `Fonction publique : ${field('Fonction publique')}`].filter(Boolean).join('\n'),
      skills: [],
      raw: { snippet: true, attribution: 'Choisir le service public', domain, department: dept, versant: field('Fonction publique') || null, incomplete: true },
    });
  }
  return { total, offers };
}

/** Fiche d'offre : données du bloc JSON-LD « JobPosting » (description complète, date, secteur) + date limite du texte. */
/** Adresse de candidature publiée sur la page (lien mailto: ou adresse écrite), hors adresses automatiques. Aucune adresse n'est inventée. */
const candidateEmail = (page) => {
  const found = [...String(page).matchAll(/mailto:([^"'\s<>?&]+)/gi)].map((m) => m[1]);
  const text = [...htmlToText(page).matchAll(new RegExp(EMAIL_RE.source, 'g'))].map((m) => m[0]);
  return [...found, ...text].map((e) => { try { return decodeURIComponent(e).trim().toLowerCase(); } catch { return e.trim().toLowerCase(); } }).find((e) => EMAIL_RE.test(e) && !/no-?reply|ne-pas-repondre|donotreply/.test(e)) ?? null;
};

export function parseDetailPage(html) {
  const jp = jobPostingOf(html);
  if (!jp) return null;
  const description = String(jp.Description ?? jp.description ?? '').replace(/\r/g, '').trim();
  const org = typeof jp.hiringOrganization === 'string' ? jp.hiringOrganization : jp.hiringOrganization?.name;
  return {
    description,
    publishedAt: slashDateToIso(jp.datePosted),
    contactEmail: candidateEmail(html),
    skills: [],
    raw: {
      incomplete: false,
      industry: jp.industry || null,
      education: jp.educationRequirements || null,
      experience: jp.experienceRequirements || null,
      organisation: org || null,
      deadline: deadlineOf(htmlToText(html)),
      applyUrl: null, // la candidature se fait sur le site de l'offre : on n'envoie rien automatiquement
    },
  };
}

/**
 * Source « agrégateur » : activée dans Agrégateurs (sources.servicepublic.enabled), jamais par défaut.
 * - métiers actifs → domaines du site (ex. Communication) ; sinon liste générale ;
 * - pages du plus récent au plus ancien, arrêt à la fenêtre (30 jours par défaut, réglable) ;
 * - filtres métiers et zone AVANT la lecture des fiches ; fiches (description complète) pour les offres retenues, plafonnées.
 */
export function createServicePublicSource(config, { fetchImpl = fetch, sleep, delayMs = 0, known, knownDetail } = {}) {
  const cfg = config.search.sources?.servicepublic ?? {};
  return {
    name: 'servicepublic',
    enabled: cfg.enabled === true,
    disabledReason: 'désactivée (Sites d’emploi → Choisir le service public)',
    async fetch(search, { log } = {}) {
      const src = 'servicepublic';
      const reader = createPoliteReader({ fetchImpl, sleep, delayMs: Math.max(0, Number(cfg.delayMs) || 0), log: (e) => log?.({ source: src, ...e }) }); // aucun délai imposé : robots.txt et les arrêts sur blocage restent appliqués
      const cache = createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
      const deadline = Infinity; // aucun budget de temps : la période d'âge et le métier bornent la lecture
      const view = { ...search, sources: config.search.sources ?? search.sources }; // réglages propres à l'agrégateur
      const days = ageDaysFor(view, src);
      const cutoff = Date.now() - (days * 24 + 24) * 3600_000; // date sans heure : un jour de marge
      const maxPages = Number(cfg.maxPages) > 0 ? Number(cfg.maxPages) : PAGE_GUARD; // maxPages réservé à la sonde « Tester »
      // domaines des métiers actifs ; un métier sans domaine équivalent est cherché dans la liste générale
      const domains = cspDomainsFor(view);
      const generalNeeded = !domains.length || (!Array.isArray(cfg.domains) && unfilteredTargets(view.targets ?? [], cspDomainsForTargets).length > 0);
      const plan = [...domains, ...(generalNeeded ? [null] : [])];
      const collected = [];
      const seenIds = new Set();
      for (const domain of plan) {
        const base = domain ? `${BASE}/nos-offres/filtres/domaine/${domain}/` : LIST_URL;
        const found = await scanList({
          reader, source: src, log, cutoffMs: cutoff, cache, deadline,
          pageUrl: (page) => (page === 1 ? base : `${base}page/${page}/`),
          pages: Array.from({ length: maxPages }, (_, i) => i + 1),
          parse: parseListPage,
        });
        for (const o of found) {
          if (seenIds.has(o.sourceId)) continue;
          seenIds.add(o.sourceId);
          const v = listFilter(o, search, cutoff);
          if (v.ok) collected.push(o);
          else log?.({ source: src, offer: o.title, action: 'offer.prefilter', result: `écartée : ${v.reason}` });
        }
      }
      collected.sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')));
      log?.({ source: src, action: 'scrape.done', result: nb`${collected.length} offre(s) retenue(s) (${domains.length ? `domaines ${domains.join(', ')}` : 'liste générale'}${generalNeeded && domains.length ? ' + liste générale pour les autres métiers' : ''}, ${days} j)` });
      const maxDetails = cfg.maxDetails === undefined ? Infinity : Math.max(0, Number(cfg.maxDetails) || 0); // toutes les offres retenues sont lues (0 réservé à la sonde)
      const detailed = await withDetails(collected, { reader, source: src, max: maxDetails, known: knownDetail ?? known, cache, deadline, parseDetail: parseDetailPage, log: (e) => log?.({ source: src, ...e }) });
      return afterDetail(detailed, search, log, src);
    },
  };
}

