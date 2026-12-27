import { createFranceTravailSource } from './francetravail.js';
import { createCareerSiteSource } from './careersite.js';
import { createJobspySource } from './jobspy.js';
import { createMakesenseSource } from './makesense.js';
import { createFeedsSource } from './feeds.js';
import { createServicePublicSource } from './service-public.js';
import { createEmploiTerritorialSource } from './emploi-territorial.js';
import { BOARDS, createBoardSource } from './boards.js';
import { createCareersSource } from './career-pages.js';
import { knownWithDetail, knownAny } from './scraper-common.js';
import { saveOffer, mergeDuplicate, safeJson } from '../db/jobs.js';
import { now } from '../db/index.js';
import { passesRelevance } from '../matching/relevance.js';
import { norm } from '../util/text.js';
import { passesLocation } from '../util/geo.js';
import { maxAgeHoursOf, searchForSource, ageDaysFor, SCRAPER_KEYS } from '../search-config.js';
import { dropOutOfZone, dropOutOfTargets } from '../maintenance/scope.js';

/** Toutes les sources ; chacune porte `enabled` (identifiants + réglage) et `disabledReason`. */
export function defaultSources(config, deps = {}) {
  const ftOn = config.search.sources?.francetravail?.enabled !== false;
  const ft = createFranceTravailSource(config, deps.francetravail);
  if (!ftOn) ft.enabled = false;
  ft.disabledReason = !ftOn ? 'désactivée dans la configuration' : 'FT_CLIENT_ID / FT_CLIENT_SECRET non renseignés';
  const careers = createCareerSiteSource(config, deps.careersite);
  careers.disabledReason = 'aucun site carrière déclaré (sources.careerSites)';
  return [ft, createJobspySource(config, deps.jobspy), careers, createFeedsSource(config, deps.feeds), createServicePublicSource(config, deps.servicepublic), createEmploiTerritorialSource(config, deps.emploiterritorial), createMakesenseSource(config, deps.makesense), ...BOARDS.map((b) => createBoardSource(b.id, config, { ...deps.boards, ...deps[b.id] })), createCareersSource(config, deps.careers)];
}

/** Statuts d'une candidature au-delà de la recherche : l'offre n'est plus proposée comme nouvelle. */
export const TREATED_STATUSES = ['APPROVED', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED', 'CLOSED'];

/** Identifiant d'offre (`job_offers.source`) → clé de réglage (`sources.<clé>`). */
const SOURCE_KEY = { 'service-public': 'servicepublic', 'emploi-territorial': 'emploiterritorial' };

/** Filtres de base appliqués avant tout enregistrement (contrat, ancienneté, intitulés exclus). */
export function acceptOffer(o, search, nowDate = new Date()) {
  const reasons = [];
  if (o.contractType && !(search.contractTypes ?? ['CDI', 'CDD']).includes(o.contractType)) reasons.push(`contrat ${o.contractType}`);
  const t = ` ${norm(o.title)} `;
  for (const k of search.excludeTitleKeywords ?? []) if (t.includes(` ${norm(k)}`)) reasons.push(`intitulé exclu (« ${k.trim()} »)`);
  // âge maximal : réglage propre à l'agrégateur d'origine (Agrégateurs → « Âge maximal »), sinon le réglage global
  const key = SOURCE_KEY[o.source] ?? o.source;
  const ownAge = Number(search.sources?.[key]?.maxAgeDays) > 0 || SCRAPER_KEYS.includes(key); // réglage avancé ou défaut propre aux agrégateurs publics (30 j), sinon le global
  const limitH = ownAge ? ageDaysFor(search, key) * 24 : (search.maxAgeHours ?? (search.maxAgeDays ? search.maxAgeDays * 24 : null));
  if (o.publishedAt && limitH) {
    const ageH = (nowDate - new Date(o.publishedAt)) / 3600_000;
    // une date sans heure (ou minuit pile) est approximative : on laisse un jour de marge ; sinon 2 h
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(o.publishedAt) || /T00:00:00(\.0+)?(Z|[+-]00:?00)?$/.test(o.publishedAt);
    if (ageH > limitH + (dateOnly ? 24 : 2)) reasons.push(`trop ancienne (${ageH < 48 ? `${Math.round(ageH)} h` : `${Math.round(ageH / 24)} j`})`);
  }
  const rel = passesRelevance(o, search);
  if (!rel.ok) reasons.push(rel.reason);
  const loc = passesLocation(o, search.location);
  if (!loc.ok) reasons.push(loc.reason);
  return { ok: reasons.length === 0, reasons };
}

/**
 * Collecte auprès de toutes les sources actives, filtre, dédoublonne, enregistre.
 * @returns {{runId:number, found:number, inserted:number[], duplicates:number, rejected:number, errors:number}}
 */
/** Filtre (acceptOffer), dédoublonne (saveOffer) et enregistre des offres ; réutilisé par la recherche. */
export function ingestOffers({ db, config, logger }, offers, stats = { found: 0, inserted: [], duplicates: 0, rejected: 0 }, nowDate = new Date()) {
  const { log } = logger;
  for (const o of offers) {
    try {
      const verdict = acceptOffer(o, config.search, nowDate);
      if (!verdict.ok) {
        stats.rejected++;
        log({ source: o.source, offer: o.title, action: 'offer.filter', result: `écartée : ${verdict.reasons.join(', ')}` });
        continue;
      }
      const r = saveOffer(db, o);
      if (r.status === 'duplicate') {
        stats.duplicates++;
        // une offre déjà traitée (postulée, écartée, en entretien…) n'est jamais remise en avant
        const app = db.prepare('SELECT status FROM applications WHERE job_id = ?').get(r.id);
        // même annonce trouvée par une autre voie (JobSpy + flux…) : on garde la meilleure description, sans doublon
        const m = app && TREATED_STATUSES.includes(app.status) ? { merged: false } : mergeDuplicate(db, r.id, o);
        if (m.enriched) {
          stats.enriched = (stats.enriched ?? 0) + 1;
          log({ source: o.source, offer: o.title, action: 'offer.merge', result: `#${r.id} complétée avec le texte trouvé via ${o.source}` });
        }
        if (app && TREATED_STATUSES.includes(app.status)) {
          stats.alreadyTreated++;
          log({ source: o.source, offer: o.title, action: 'offer.dedupe', result: `déjà traitée (#${r.id}, ${app.status}) : non remise en avant` });
        } else log({ source: o.source, offer: o.title, action: 'offer.dedupe', result: `doublon de #${r.id} (${r.reason})` });
      } else {
        stats.inserted.push(r.id);
        log({ source: o.source, offer: o.title, action: 'offer.new', result: `#${r.id} ${o.company ?? ''} — ${o.location ?? ''}` });
      }
    } catch (e) {
      // une offre qui ne peut pas être traitée ne doit jamais faire échouer toute la recherche : on la signale et on continue
      stats.errors = (stats.errors ?? 0) + 1;
      log({ source: o?.source, offer: o?.title, action: 'offer.save', result: 'échec', error: e });
    }
  }
  return stats;
}

export async function collectOffers(ctx, { sources, now: nowDate = new Date(), onSource = () => {}, isCancelled = () => false } = {}) {
  const { db, config, logger } = ctx;
  // actualisation : les offres NON traitées qui ne sont plus dans la zone choisie disparaissent avant la nouvelle recherche
  dropOutOfZone(ctx);
  dropOutOfTargets(ctx); // et les offres qui ne correspondent plus à aucun métier actif
  const known = knownAny(db); // offres déjà enregistrées : la lecture de la liste s'arrête (agrégateurs lus sur pages)
  const knownDetail = knownWithDetail(db); // fiches déjà complètes : pas de nouvelle lecture de fiche
  const list = sources ?? defaultSources(config, { servicepublic: { known, knownDetail }, emploiterritorial: { known, knownDetail }, makesense: { known: knownDetail }, boards: { known: knownDetail } });
  const { log } = logger;
  const runId = Number(db.prepare('INSERT INTO search_runs (started_at) VALUES (?)').run(now()).lastInsertRowid);
  const stats = { runId, found: 0, inserted: [], duplicates: 0, rejected: 0, errors: 0, alreadyTreated: 0 };
  // Les sources actives sont interrogées EN PARALLÈLE (la plus lente donne le temps total) ; les offres sont ensuite enregistrées dans l'ordre des sources.
  const active = [];
  for (const src of list) {
    if (!src.enabled) {
      log({ source: src.name, action: 'source.skip', result: src.disabledReason ?? 'non configurée' });
      onSource({ name: src.name, state: 'skip', reason: src.disabledReason ?? 'non configurée' });
    } else active.push(src);
  }
  const fetched = await Promise.all(
    active.map(async (src) => {
      const t0 = Date.now();
      // avancement en direct (pages lues, fiches lues) et lecture incomplète : relayés à la barre de progression
      const live = { listPages: 0, listed: 0, detailsDone: 0, detailsTotal: 0 };
      const partial = [];
      const srcLog = (e) => {
        log(e);
        if (e?.action === 'scrape.progress') {
          if (e.phase === 'list') Object.assign(live, { listPages: e.pages, listed: e.listed });
          else Object.assign(live, { detailsDone: e.done, detailsTotal: e.total });
          onSource({ name: src.name, state: 'run', progress: { ...live }, startedAt: t0 });
        } else if (e?.action === 'scrape.partial') partial.push(e.result);
      };
      onSource({ name: src.name, state: 'run', startedAt: t0 });
      try {
        const offers = await src.fetch(searchForSource(config.search, src.name), { log: srcLog });
        onSource({ name: src.name, state: 'ok', found: offers.length, ms: Date.now() - t0, progress: { ...live }, partial: partial.length ? partial.join(' ; ') : null });
        return { src, offers, failed: false };
      } catch (e) {
        stats.errors++;
        log({ source: src.name, action: 'source.fetch', result: 'échec', error: e });
        onSource({ name: src.name, state: 'error', reason: e.message, refused: e.name === 'ScrapeBlockedError', signedOut: Boolean(e.signedOut), ms: Date.now() - t0 });
        return { src, offers: [], failed: true };
      }
    }),
  );
  // recherche annulée pendant l'interrogation : rien n'est enregistré
  if (isCancelled()) {
    db.prepare('UPDATE search_runs SET finished_at=?, found=0, new_offers=0, duplicates=0 WHERE id=?').run(now(), runId);
    log({ source: 'search', action: 'search.cancel', result: 'annulée : aucune offre enregistrée' });
    return { ...stats, cancelled: true };
  }
  // France Travail : une recherche complète et non tronquée sert à repérer les offres retirées (signalées, jamais supprimées)
  const ft = fetched.find((x) => x.src.name === 'francetravail');
  if (ft && !ft.failed && ft.offers.length > 0 && ft.offers.length < 1000) markFtAbsence(db, new Set(ft.offers.map((o) => String(o.sourceId))), config.search, nowDate);
  for (const { offers } of fetched) {
    stats.found += offers.length;
    ingestOffers(ctx, offers, stats, nowDate);
  }
  db.prepare('UPDATE search_runs SET finished_at=?, found=?, new_offers=?, duplicates=? WHERE id=?').run(now(), stats.found, stats.inserted.length, stats.duplicates, runId);
  return stats;
}

/**
 * France Travail : une offre encore à traiter, publiée dans la fenêtre de recherche, qui n'apparaît plus dans les résultats
 * porte la date de disparition (`raw.absentSince`). Elle reste visible ; elle est effacée si l'offre revient.
 */
export function markFtAbsence(db, seenIds, search, nowDate = new Date()) {
  const cutoff = new Date(nowDate.getTime() - maxAgeHoursOf(search) * 3600_000).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT j.id, j.source_id, j.raw FROM job_offers j JOIN applications a ON a.job_id = j.id
    WHERE j.source = 'francetravail' AND a.status IN ('DISCOVERED','REVIEW') AND COALESCE(j.published_at, j.discovered_at) >= ?`).all(cutoff);
  const upd = db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?');
  for (const r of rows) {
    const raw = safeJson(r.raw, {});
    const seen = seenIds.has(String(r.source_id));
    if (seen && raw.absentSince) {
      delete raw.absentSince;
      upd.run(JSON.stringify(raw), r.id);
    } else if (!seen && !raw.absentSince) {
      raw.absentSince = nowDate.toISOString().slice(0, 10);
      upd.run(JSON.stringify(raw), r.id);
    }
  }
}
