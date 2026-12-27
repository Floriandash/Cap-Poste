/**
 * MESURES (preuves des objectifs du mode quasi automatique) :
 *  - durée « lien collé → dossier prêt » (kind = 'link'),
 *  - durée de préparation d'une offre (kind = 'prepare'),
 *  - nombre d'appels IA par candidature (tout appel fait pendant une mesure lui est rattaché).
 * Les appels IA sont comptés par le client IA (src/llm/client.js) via `noteAiCall`, dans le contexte asynchrone de la mesure en cours.
 * Rien n'est envoyé ailleurs : une ligne par mesure dans la table `metrics`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage();

/** Un appel IA vient d'avoir lieu (réel ou servi par le cache). Sans mesure en cours, rien n'est compté. */
export function noteAiCall({ cached = false } = {}) {
  const s = scope.getStore();
  if (!s) return;
  if (cached) s.aiCached += 1;
  else s.aiCalls += 1;
}

/** Rattache la mesure en cours à une offre dès qu'elle est connue (ex. : lien collé, l'offre est créée en cours de route). */
export function setMeasureJob(jobId) {
  const s = scope.getStore();
  if (s && !s.jobId) s.jobId = jobId;
}

/** Mesure en cours (ou null) : utile pour savoir combien d'appels IA ont déjà été faits. */
export const currentMeasure = () => scope.getStore() ?? null;

/**
 * Exécute `fn` en mesurant sa durée et ses appels IA, puis enregistre une ligne. Une mesure imbriquée remonte ses appels à la mesure parente.
 * @param {{db}} ctx
 * @param {{jobId?:number|null, kind:string, detail?:string}} what
 */
export async function withMeasure(ctx, { jobId = null, kind, detail = null }, fn) {
  const parent = scope.getStore();
  const s = { aiCalls: 0, aiCached: 0, jobId, kind };
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  let ok = 1;
  try {
    return await scope.run(s, fn);
  } catch (e) {
    ok = 0;
    throw e;
  } finally {
    if (parent) {
      parent.aiCalls += s.aiCalls;
      parent.aiCached += s.aiCached;
    }
    try {
      ctx.db?.prepare('INSERT INTO metrics (job_id, kind, started_at, ms, ai_calls, ai_cached, ok, top, detail) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(s.jobId ?? parent?.jobId ?? null, kind, startedAt, Date.now() - t0, s.aiCalls, s.aiCached, ok, parent ? 0 : 1, detail);
    } catch {
      /* table absente (base de test ancienne) : la mesure ne bloque jamais le travail */
    }
  }
}

/** Enveloppe un client IA de test (faux `json`/`text`) pour que ses appels soient comptés comme ceux du vrai client. */
export function countingLlm(llm) {
  const wrap = (fn) => (fn ? async (...a) => { noteAiCall(); return fn(...a); } : fn);
  return { ...llm, json: wrap(llm.json?.bind(llm)), text: wrap(llm.text?.bind(llm)) };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Résumé lisible des mesures sur `days` jours : durées médianes et appels IA par candidature. */
export function metricsSummary(db, { days = 30, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const rows = (kind) => db.prepare('SELECT ms, ai_calls, job_id FROM metrics WHERE kind = ? AND ok = 1 AND started_at >= ?').all(kind, since);
  const link = rows('link');
  const prep = rows('prepare');
  const review = rows('review');
  // appels IA par candidature : mesures de premier niveau seulement (une mesure imbriquée remonte déjà ses appels)
  const perJob = db.prepare('SELECT job_id, SUM(ai_calls) calls FROM metrics WHERE job_id IS NOT NULL AND top = 1 AND started_at >= ? GROUP BY job_id').all(since);
  return {
    days,
    link: { count: link.length, medianMs: median(link.map((r) => r.ms)), maxMs: link.length ? Math.max(...link.map((r) => r.ms)) : null },
    prepare: { count: prep.length, medianMs: median(prep.map((r) => r.ms)) },
    review: { count: review.length, medianMs: median(review.map((r) => r.ms)) },
    aiPerApplication: { count: perJob.length, median: median(perJob.map((r) => r.calls)), max: perJob.length ? Math.max(...perJob.map((r) => r.calls)) : null },
  };
}
