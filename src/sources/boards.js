import { nb } from '../util/accord.js';
import path from 'node:path';
import { createPoliteReader, decodeEntities, stripTags, htmlToText, jobPostingOf, ScrapeBlockedError } from './scrape.js';
import { extractJobPostings, mapJobPosting } from './careersite.js';
import { knownContract, detectRemote, EMAIL_RE } from './offer.js';
import { ageDaysFor } from '../search-config.js';
import { listFilter, withDetails, afterDetail } from './scraper-common.js';
import { createScrapeCache } from './scrape-cache.js';

/**
 * SITES D'EMPLOI FRANÇAIS lus sur leurs pages publiques, avec vos métiers comme mots-clés.
 *  - lecture directe : Meteojob, Talent.com, ProfilCulture, HelloWork ;
 *  - lecture dans VOTRE navigateur (site-browser.js), sur votre clic : HelloWork.
 * Cadremploi, APEC et Welcome to the Jungle ont été retirés : ils refusent la lecture. Reste l'ajout par lien.
 * Le programme se présente sous son vrai nom et n'imite pas un navigateur. Un refus (403, 429, CAPTCHA) arrête la lecture du site,
 * qui n'est plus sollicité automatiquement pendant 24 h.
 * Format de HelloWork : d'après job-scrapper (https://github.com/iliesseu28/job-scrapper, licence MIT).
 */
const enc = encodeURIComponent;
const text = (s) => stripTags(s) || null;
const abs = (base, href) => new URL(decodeEntities(href), base).href;

/** « il y a 5 jours », « hier », « aujourd'hui » → date ISO (approchée au jour près au-delà de 24 h) ; null si absent. */
export function relativeDate(raw, now = Date.now()) {
  const t = String(raw ?? '').toLowerCase().replace(/&#39;|&#x27;|’/g, "'");
  if (/aujourd'hui|à l'instant/.test(t)) return new Date(now).toISOString();
  if (/\bhier\b/.test(t)) return new Date(now - 24 * 3600_000).toISOString();
  const m = t.match(/il y a (?:plus de |environ )?(\d+|une?)\+?\s*(minute|heure|jour|semaine|mois|an)/);
  if (!m) return null;
  const n = /^\d/.test(m[1]) ? Number(m[1]) : 1;
  return new Date(now - n * { minute: 1 / 60, heure: 1, jour: 24, semaine: 168, mois: 730, an: 8760 }[m[2]] * 3600_000).toISOString();
}

/** « 23/12/26 » ou « 23/12/2026 » → « 2026-12-23 ». */
const shortDate = (s) => {
  const m = String(s ?? '').match(/(\d{2})\/(\d{2})\/(\d{4}|\d{2})\b/);
  return m ? `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}` : null;
};
/** Étiquettes de contrat d'une carte : « CDD » + « Stage » désigne un stage. */
const boardContract = (...tags) => (tags.some((t) => /^stage/i.test(t)) ? 'STAGE' : tags.some((t) => /^(alternance|apprentissage)/i.test(t)) ? 'ALTERNANCE' : knownContract(...tags));
const remoteOf = (s) => (/t[ée]l[ée]travail|hybride|distanciel/i.test(s ?? '') ? detectRemote(`télétravail ${s}`) : null);
const offer = (label, o) => ({ company: null, location: null, contractType: null, salary: null, remote: null, publishedAt: null, description: '', skills: [], ...o, raw: { attribution: label, incomplete: !o.description } });

// ── Lecture des listes (une fonction pure par site) ──────────────────────────────────────────────

export function parseMeteojob(html, now) {
  return String(html).split(/<article\b/).slice(1).flatMap((card) => {
    const m = card.match(/<h2[^>]*>\s*<a[^>]*href="\/jobs\/(\d+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!m) return [];
    const facts = [...card.split('</h2>')[1].matchAll(/<span[^>]*>((?:(?!<\/?span)[\s\S]){2,900}?)<\/span>/g)].map((x) => text(x[1])).filter((x) => x && x.length < 80);
    return [offer('Meteojob', {
      sourceId: m[1], url: `https://www.meteojob.com/jobs/${m[1]}`, title: text(m[2]), company: text(card.match(/<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/)?.[1]),
      location: facts.find((f) => /\(\d[\dAB]\d?\)$/.test(f)) ?? null, contractType: boardContract(...facts), salary: facts.find((f) => /€/.test(f)) ?? null,
      remote: remoteOf(facts.find((f) => /télétravail/i.test(f))), publishedAt: relativeDate(facts.find((f) => /il y a|hier|aujourd/i.test(f)), now),
    })];
  });
}

export function parseTalent(html) {
  return String(html).split(/(?=<div[^>]*data-new-id="\d+")/).slice(1).flatMap((card) => {
    const id = card.match(/data-new-id="(\d+)"/)[1];
    const title = text(card.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1]);
    if (!title) return [];
    const place = [...(card.match(/<address[^>]*>([\s\S]*?)<\/address>/)?.[1] ?? '').matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map((x) => text(x[1])).filter((x) => x && x !== '•');
    return [offer('Talent.com', {
      sourceId: id, url: `https://fr.talent.com/view?id=${id}`, title, company: place[0] ?? null, location: place[1]?.split(',')[0] ?? null,
      contractType: knownContract(card.match(/<span[^>]*>(CDI|CDD|Intérim|Stage|Alternance|Freelance)<\/span>/i)?.[1]), publishedAt: card.match(/<time[^>]*dateTime="([^"]+)"/i)?.[1] ?? null,
    })];
  });
}

export function parseProfilculture(html) {
  return [...String(html).matchAll(/<a class="link_offre" href="([^"]+?-(\d+)\.html)">([\s\S]*?)<\/article>/g)].map((m) => {
    const small = [...m[3].matchAll(/<small>([\s\S]*?)<\/small>/g)].map((x) => text(x[1]));
    const spans = [...m[3].matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)].map((x) => text(x[1]) ?? '');
    return offer('ProfilCulture', {
      sourceId: m[2], url: abs('https://www.profilculture.com', m[1]), title: text(m[3].match(/<h6[^>]*>([\s\S]*?)<\/h6>/)?.[1]) ?? '', company: small[0] ?? null, location: small[1] ?? null,
      contractType: boardContract(...spans), publishedAt: shortDate(spans.at(-1)),
    });
  }).filter((o) => o.title);
}

/** Fiche ProfilCulture : pas de données structurées, le texte est dans la colonne de gauche. */
export function parseProfilcultureDetail(html) {
  const body = String(html).match(/<div class="left_col">([\s\S]*?)<div class="contact">/)?.[1];
  const description = body ? htmlToText(body) : '';
  return description.length > 80 ? { description, contactEmail: description.match(EMAIL_RE)?.[0] ?? null, raw: {} } : null;
}

export function parseHellowork(html, now) {
  return String(html).split(/(?=<li[^>]*data-id-storage-item-id="\d+")/).slice(1).flatMap((card) => {
    const id = card.match(/data-id-storage-item-id="(\d+)"/)[1];
    const title = card.match(/name="title" value="([^"]*)"/)?.[1] ?? card.match(/data-cy="offerTitle"[^>]*?\stitle="([^"]+)"/)?.[1] ?? card.match(/<p class="typo-l[^"]*">([^<]+)<\/p>/)?.[1];
    if (!title?.trim()) return [];
    const tags = [...card.matchAll(/data-cy="(?:contractCard|contractTag)"[\s\S]*?>\s*([^<]+?)\s*<\/div>/g)].map((x) => decodeEntities(x[1]));
    return [offer('HelloWork', {
      sourceId: id, url: `https://www.hellowork.com/fr-fr/emplois/${id}.html`, title: decodeEntities(title),
      company: decodeEntities(card.match(/name="company" value="([^"]*)"/)?.[1] ?? card.match(/<img[^>]+alt="([^"]+?) recrutement"/)?.[1] ?? '') || null,
      location: decodeEntities(card.match(/data-cy="localisationCard"[\s\S]*?>\s*([^<]+?)\s*<\/div>/)?.[1] ?? '') || null,
      contractType: boardContract(...tags), remote: remoteOf(tags.find((t) => /télétravail|hybride|distanciel/i.test(t))),
      publishedAt: relativeDate(card.match(/il y a \d+\+?\s*(?:minute|heure|jour|semaine|mois|an)s?|aujourd.{1,6}hui|\bhier\b|à l.instant/i)?.[0], now),
    })];
  });
}

/** Fiche avec données structurées « JobPosting » (format commun à la plupart des sites). */
export function parseStructuredDetail(html) {
  const jp = extractJobPostings(html)[0] ?? jobPostingOf(html);
  if (!jp) return null;
  const o = mapJobPosting(jp, { siteName: '', pageUrl: '' });
  return { description: o.description, publishedAt: o.publishedAt, skills: o.skills, contactEmail: o.contactEmail, company: o.company || null, location: o.location, contractType: o.contractType, salary: o.salary, remote: o.remote, raw: {} };
}

// ── Catalogue ──────────────────────────────────────────────────────────────────────────────────────

/** Ville transmise au site : seulement si votre zone est limitée (sinon recherche nationale). */
const cityOf = (search) => {
  const l = search?.location ?? {};
  return l.home && (l.maxDistanceKm != null || l.departments?.length) ? String(l.home).replace(/\s*\(?\d{5}\)?/, '').trim() : '';
};

export const BOARDS = [
  {
    id: 'meteojob', label: 'Meteojob', site: 'https://www.meteojob.com', pages: 2, parse: parseMeteojob, detail: parseStructuredDetail,
    listUrl: (q, p, city) => `https://www.meteojob.com/jobs?what=${enc(q)}${city ? `&where=${enc(city)}` : ''}${p > 1 ? `&page=${p}` : ''}`,
  },
  {
    id: 'talent', label: 'Talent.com', site: 'https://fr.talent.com', pages: 2, parse: parseTalent, detail: parseStructuredDetail,
    listUrl: (q, p, city) => `https://fr.talent.com/jobs?k=${enc(q)}&l=${enc(city || 'France')}${p > 1 ? `&p=${p}` : ''}`,
  },
  {
    id: 'profilculture', label: 'ProfilCulture', site: 'https://www.profilculture.com', about: 'culture, médias et communication', pages: 5, noQuery: true, parse: parseProfilculture, detail: parseProfilcultureDetail,
    listUrl: (_q, p) => `https://www.profilculture.com/annonce/Emplois-culture-communication-1${p > 1 ? `-page${p}` : ''}`,
  },
  {
    id: 'hellowork', label: 'HelloWork', site: 'https://www.hellowork.com', notice: 'Ses conditions interdisent la lecture par un programme : désactivez-le si vous préférez', pages: 2, ignoreRobots: true, parse: parseHellowork, detail: parseStructuredDetail,
    listUrl: (q, p, city) => `https://www.hellowork.com/fr-fr/emploi/recherche.html?k=${enc(q)}${city ? `&l=${enc(city)}` : ''}&st=date&d=all${p > 1 ? `&p=${p}` : ''}`,
    browser: true,
  },
];
export const boardOf = (id) => BOARDS.find((b) => b.id === id) ?? null;

/** Mots-clés envoyés à un site : vos intitulés, sans les variantes déjà couvertes par un intitulé plus court. */
export function boardQueries(search, max = 8) {
  const all = [...new Set((search.searchKeywords ?? []).map((q) => q.trim()).filter(Boolean))];
  const low = all.map((q) => q.toLowerCase());
  return all.filter((q, i) => !low.some((o, j) => j !== i && low[i].startsWith(`${o} `))).slice(0, max);
}
export const cityFor = cityOf;

/** Repos après un refus : un site qui a dit non n'est pas redemandé à chaque recherche. */
export const REST_MS = 24 * 3600_000;
export const siteCache = (config) => createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
export const refusalOf = (config, id) => siteCache(config).get(`refus:${id}`, REST_MS) || null;
/** Sites lus dans votre navigateur depuis moins d'un jour : inutile de les reproposer après chaque recherche. */
export const markBrowserRead = (config, id) => siteCache(config).set(`lecture:${id}`, new Date().toISOString());
export const browserReads = (config, ids) => ids.filter((id) => siteCache(config).get(`lecture:${id}`, REST_MS));

/** Source d'offres (même contrat que les autres) pour un site lu directement. */
export function createBoardSource(id, config, { fetchImpl = fetch, sleep, known } = {}) {
  const board = boardOf(id);
  const cfg = config.search.sources?.[id] ?? {};
  return {
    name: id,
    enabled: cfg.enabled === true,
    disabledReason: `désactivée (Sites d’emploi → ${board.label})`,
    async fetch(search, { log } = {}) {
      const cache = siteCache(config);
      const hint = board.browser ? ' Utilisez « Lire dans mon navigateur » (page « Sites d’emploi »).' : '';
      if (cache.get(`refus:${id}`, REST_MS)) throw new ScrapeBlockedError(`${board.label} a refusé la lecture automatique il y a moins de 24 h : pas de nouvel essai pour l’instant.${hint}`);
      const reader = createPoliteReader({ fetchImpl, sleep, delayMs: Math.max(0, Number(cfg.delayMs ?? 400) || 0), respectRobots: !board.ignoreRobots, log: (e) => log?.({ source: id, ...e }) });
      const days = ageDaysFor({ ...search, sources: config.search.sources ?? search.sources }, id);
      const cutoff = Date.now() - (days * 24 + 24) * 3600_000;
      const city = cityOf(search);
      const pages = Math.max(1, Math.min(board.pages, Number(cfg.maxPages) || board.pages));
      const queries = board.noQuery ? [''] : boardQueries(search, cfg.maxPages === 1 ? 1 : Number(cfg.maxQueries) || 8);
      const seen = new Map();
      let read = 0;
      let refused = null;
      let lastError = null;
      for (const q of queries) {
        for (let p = 1; p <= pages && !refused; p++) {
          const url = board.listUrl(q, p, city);
          try {
            let list = cache.get(`list:${url}`);
            if (list === undefined) {
              list = board.parse(await reader.get(url));
              if (list.length) cache.set(`list:${url}`, list);
            }
            read++;
            const fresh = list.filter((o) => !seen.has(o.sourceId));
            for (const o of fresh) seen.set(o.sourceId, { ...o, source: id });
            log?.({ source: id, action: 'scrape.progress', phase: 'list', pages: read, listed: seen.size });
            if (!fresh.length) break;
          } catch (e) {
            lastError = e;
            if (e instanceof ScrapeBlockedError) refused = e;
            else log?.({ source: id, action: 'scrape.partial', result: `« ${q || 'liste'} », page ${p} : ${e.message}` });
            break;
          }
        }
        if (refused) break;
      }
      if (refused) {
        cache.set(`refus:${id}`, refused.message);
        log?.({ source: id, action: 'scrape.blocked', result: refused.message });
        if (!seen.size) throw new ScrapeBlockedError(`${board.label} refuse la lecture automatique (${refused.message.replace(/ \(aucun contournement\)/, '')}).${hint}`);
        log?.({ source: id, action: 'scrape.partial', result: 'le site a refusé la suite de la lecture : liste incomplète' });
      } else if (!seen.size && lastError) throw lastError;
      const kept = keepMatching([...seen.values()], search, cutoff, (e) => log?.({ source: id, ...e }));
      log?.({ source: id, action: 'scrape.list', result: nb`${seen.size} offre(s) lue(s), ${kept.length} pour vos métiers et votre zone` });
      const max = cfg.maxDetails === undefined ? 60 : Number(cfg.maxDetails) || 0;
      if (board.detail && max && !refused) await withDetails(kept, { reader, source: id, max, known, parseDetail: board.detail, log, cache });
      return afterDetail(kept, search, log, id);
    },
  };
}

/** Filtres de liste communs à la lecture directe et à la lecture dans le navigateur. */
export function keepMatching(offers, search, cutoff, log) {
  return offers.filter((o) => {
    const v = listFilter(o, search, cutoff);
    if (!v.ok) log?.({ offer: o.title, action: 'offer.prefilter', result: `écartée : ${v.reason}` });
    return v.ok;
  });
}
