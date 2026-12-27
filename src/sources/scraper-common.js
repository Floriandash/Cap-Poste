import { nb } from '../util/accord.js';
import { ScrapeBlockedError } from './scrape.js';
import { passesRelevance } from '../matching/relevance.js';
import { passesLocation } from '../util/geo.js';
import { normalizeUrl } from '../util/text.js';

/**
 * Outils communs aux agrégateurs lus sur pages publiques (Choisir le service public, Emploi-Territorial) :
 *  - lecture des listes du plus récent au plus ancien, arrêt dès qu'une offre sort de la fenêtre ;
 *  - filtres AVANT la lecture des fiches (âge, métiers, zone) pour ne pas télécharger ce qui sera écarté ;
 *  - lecture des fiches seulement pour les offres retenues, plafonnée, et sautée si la fiche est déjà enregistrée.
 */

/** Fiche déjà enregistrée avec sa description : on ne la retélécharge pas. */
export function knownWithDetail(db) {
  const stmt = db.prepare('SELECT 1 FROM job_offers WHERE url_key = ? AND description IS NOT NULL AND length(description) > 200 LIMIT 1');
  return (url) => Boolean(stmt.get(normalizeUrl(url)));
}

/** Offre déjà enregistrée (avec ou sans fiche) : sert à arrêter la lecture de la liste, pas à sauter la fiche. */
export function knownAny(db) {
  const stmt = db.prepare('SELECT 1 FROM job_offers WHERE url_key = ? LIMIT 1');
  return (url) => Boolean(stmt.get(normalizeUrl(url)));
}

/** Filtres de liste : âge (fenêtre + un jour de marge, dates sans heure), métiers recherchés, zone. */
export function listFilter(o, search, cutoffMs) {
  if (o.publishedAt && new Date(o.publishedAt).getTime() < cutoffMs) return { ok: false, tooOld: true, reason: 'trop ancienne' };
  // au stade de la liste, seul l'intitulé compte (la ligne « Domaine : … » ne suffit pas à désigner le métier)
  const rel = passesRelevance({ ...o, description: '' }, search);
  if (!rel.ok) return { ok: false, reason: rel.reason };
  const loc = passesLocation(o, search.location);
  if (!loc.ok) return { ok: false, reason: loc.reason };
  return { ok: true };
}

/** Garde-fou technique contre une boucle infinie : la fenêtre d'âge et les offres déjà connues arrêtent la lecture bien avant. Ce n'est pas une limite de recherche. */
export const PAGE_GUARD = 4096;

/** Taille des lots lus en parallèle (le lecteur poli garantit au plus 2 requêtes en cours et 2 par seconde). */
export const BATCH = 2;

/**
 * Lit les pages d'une liste par lots de BATCH pages en parallèle, puis traite chaque page DANS L'ORDRE du site.
 * - résultats analysés mis en cache (une page déjà lue aujourd'hui n'est pas redemandée) ;
 * - AUCUN arrêt sur les offres déjà connues : la période entière est lue, pour qu'élargir la période (15 → 30 jours) reste complet ;
 * - arrêt à la première offre hors fenêtre (la liste est triée du plus récent au plus ancien) ;
 * - arrêt au budget de temps (`deadline`), en gardant ce qui est lu.
 * Au plus une page de trop est lue (celle du lot en cours) quand l'arrêt survient.
 */
export async function scanList({ reader, source, pageUrl, pages, parse, cutoffMs, log, cache, deadline = Infinity }) {
  const seen = new Set();
  const out = [];
  let read = 0;
  let budgetHit = false;
  let alreadyKnown = 0;
  const fetchPage = async (page) => {
    const url = pageUrl(page);
    const hit = cache?.get(`list:${url}`);
    if (hit !== undefined) return { page, parsed: hit, fromCache: true };
    try {
      const parsed = parse(await reader.get(url));
      cache?.set(`list:${url}`, parsed);
      return { page, parsed, fromCache: false };
    } catch (error) {
      return { page, error };
    }
  };
  outer: for (let i = 0; i < pages.length; i += BATCH) {
    if (Date.now() >= deadline) {
      budgetHit = true;
      log?.({ source, action: 'scrape.budget', result: `budget de temps atteint à la page ${pages[i]} : lecture arrêtée, offres déjà lues conservées` });
      log?.({ source, action: 'scrape.partial', result: `budget de temps atteint à la page ${pages[i]} : la liste est incomplète` });
      break;
    }
    const results = await Promise.all(pages.slice(i, i + BATCH).map(fetchPage));
    for (const r of results) {
      if (r.error) {
        const e = r.error;
        if (e instanceof ScrapeBlockedError) log?.({ source, action: 'scrape.blocked', result: e.message });
        else log?.({ source, action: 'scrape.page', result: `arrêt à la page ${r.page} : ${e.message}` });
        if (!read) throw e; // rien lu : erreur explicite
        log?.({ source, action: 'scrape.partial', result: `lecture interrompue à la page ${r.page} (${e.message}) : la liste est incomplète` });
        break outer; // on garde ce qui a été lu avant le blocage
      }
      read++;
      if (r.fromCache) log?.({ source, action: 'scrape.cache', result: `page ${r.page} : résultat du jour (aucune requête)` });
      if (!r.parsed.offers.length) {
        if (r.page === 1) throw new Error('page de liste illisible : la mise en page du site a peut-être changé');
        break outer;
      }
      let fresh = 0;
      let tooOld = false;
      for (const o of r.parsed.offers) {
        if (seen.has(o.sourceId)) continue;
        seen.add(o.sourceId);
        fresh++;
        if (o.publishedAt && new Date(o.publishedAt).getTime() < cutoffMs) {
          tooOld = true;
          continue;
        }
        out.push(o); // déjà enregistrée ou non : elle est COMPTÉE (l'enregistrement dédoublonne)
      }
      if (tooOld || !fresh) break outer; // liste triée par date décroissante ; page sans nouveauté = fin
    }
    log?.({ source, action: 'scrape.progress', phase: 'list', pages: read, listed: out.length }); // avancement affiché dans la barre de recherche
  }
  log?.({ source, action: 'scrape.list', result: nb`${out.length} offre(s) dans la période, ${read} page(s) lue(s)` });
  if (budgetHit && !read) throw new Error('budget de temps épuisé avant la première page : relancez la recherche ou augmentez budgetSec');
  return out;
}

/** Champs repris de la fiche seulement s'ils manquent dans la liste. */
const FILL = ['company', 'location', 'contractType', 'salary', 'remote', 'title'];

/** Durée de vie des fiches en cache (une annonce change peu d'un jour à l'autre). */
export const DETAIL_TTL = 7 * 24 * 3600_000;

/**
 * Lit la fiche des offres retenues, par lots de BATCH en parallèle (au plus `max` fiches ; lecteur poli).
 * Une fiche en erreur n'annule pas les autres ; un blocage arrête la lecture des fiches suivantes (la liste reste utilisable).
 */
export async function withDetails(offers, { reader, source, max, known = () => false, parseDetail, log, cache, deadline = Infinity }) {
  const todo = [];
  let skipped = 0;
  for (const o of offers) {
    if (known(o.url)) skipped++;
    else if (todo.length < max) todo.push(o);
  }
  const fetchDetail = async (o) => {
    try {
      const hit = cache?.get(`detail:${o.url}`, DETAIL_TTL);
      if (hit !== undefined) return { o, d: hit };
      const d = parseDetail(await reader.get(o.url));
      if (d) cache?.set(`detail:${o.url}`, d);
      return { o, d };
    } catch (error) {
      return { o, error };
    }
  };
  let done = 0;
  let blocked = false;
  for (let i = 0; i < todo.length && !blocked; i += BATCH) {
    if (Date.now() >= deadline) {
      log?.({ source, action: 'scrape.budget', result: 'budget de temps atteint : fiches restantes non lues (offres gardées avec les données de liste)' });
      break;
    }
    const results = await Promise.all(todo.slice(i, i + BATCH).map(fetchDetail));
    for (const { o, d, error } of results) {
      done++;
      if (error) {
        if (error instanceof ScrapeBlockedError) {
          log?.({ source, action: 'scrape.blocked', result: error.message });
          log?.({ source, action: 'scrape.partial', result: 'fiches restantes non lues (accès refusé par le site)' });
          blocked = true;
        } else log?.({ source, offer: o.title, action: 'scrape.detail', result: `fiche non lue : ${error.message}` });
        continue;
      }
      if (!d) {
        log?.({ source, offer: o.title, action: 'scrape.detail', result: 'fiche sans détail exploitable (offre peut-être dépubliée)' });
        continue;
      }
      Object.assign(o, {
        description: d.description || o.description,
        publishedAt: d.publishedAt || o.publishedAt,
        skills: d.skills ?? o.skills,
        contactEmail: d.contactEmail || o.contactEmail || null,
        raw: { ...o.raw, ...d.raw, incomplete: !d.description },
      });
      for (const k of FILL) if (!o[k] && d[k]) o[k] = d[k]; // la liste garde la main, la fiche complète
    }
    log?.({ source, action: 'scrape.progress', phase: 'details', done, total: todo.length });
  }
  log?.({ source, action: 'scrape.details', result: nb`${done} fiche(s), ${skipped} déjà enregistrée(s), plafond ${max}` });
  return offers;
}

/** Après lecture de la fiche : pertinence sur la description complète (les offres sans fiche gardent le filtre de liste). */
export function afterDetail(offers, search, log, source) {
  return offers.filter((o) => {
    if (o.raw?.incomplete) return true;
    const rel = passesRelevance(o, search);
    if (!rel.ok) log?.({ source, offer: o.title, action: 'offer.prefilter', result: `écartée après lecture de la fiche : ${rel.reason}` });
    return rel.ok;
  });
}
