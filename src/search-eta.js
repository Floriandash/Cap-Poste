/**
 * ESTIMATION GLOBALE d'une recherche : une seule barre et un temps restant, plutôt qu'une barre par agrégateur.
 * Les sources sont interrogées EN PARALLÈLE : le temps restant de la collecte est celui de la plus lente. Il s'appuie sur la durée
 * observée aux recherches précédentes (médiane des 5 dernières, par source) ; à défaut (première recherche), sur des valeurs
 * indicatives. Il est affiné en direct quand le nombre de fiches ou d'offres à traiter est connu. Moins il y a de sources
 * connectées, plus la barre avance vite.
 */
const DEFAULT_MS = { francetravail: 6000, jobspy: 90_000, servicepublic: 30_000, emploiterritorial: 12_000, feeds: 6000, careersite: 15_000, other: 15_000 };
const INGEST_MS = 1500; // enregistrement et dédoublonnage après la collecte
const KEEP = 5;

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

export function loadTiming(db) {
  try {
    return JSON.parse(db.prepare("SELECT value FROM state WHERE key = 'search_timing'").get()?.value ?? '{}');
  } catch {
    return {};
  }
}

/** Mémorise les durées de cette recherche (sources, tri local par offre). */
export function recordTiming(db, job) {
  const t = loadTiming(db);
  t.sources ??= {};
  for (const s of job.sources ?? []) {
    if ((s.state === 'ok' || s.state === 'error') && s.ms > 0 && !s.partial) t.sources[s.name] = [...(t.sources[s.name] ?? []), s.ms].slice(-KEEP);
  }
  if (job.scoreMs > 0 && job.collected?.inserted?.length > 0) t.scorePerOffer = [...(t.scorePerOffer ?? []), job.scoreMs / job.collected.inserted.length].slice(-KEEP);
  try {
    db.prepare("INSERT INTO state (key, value) VALUES ('search_timing', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(t));
  } catch { /* mémorisation facultative */ }
  return t;
}

/** @returns {{ fraction:number, remainingMs:number|null, known:boolean, stage:string, done:number, total:number }} */
export function estimateSearch(job, timing = {}, now = Date.now()) {
  const sources = job.sources ?? [];
  const elapsed = Math.max(0, now - (job.startedAt ?? now));
  let known = sources.length > 0;
  const total = sources.length;
  const done = sources.filter((s) => s.state === 'ok' || s.state === 'error').length;
  let collectRemaining = 0;
  for (const s of sources) {
    if (s.state === 'ok' || s.state === 'error') continue;
    const hist = median(timing.sources?.[s.name] ?? []);
    if (!hist) known = false;
    const expected = hist ?? DEFAULT_MS[s.name] ?? DEFAULT_MS.other;
    const el = Math.max(0, now - (s.startedAt ?? job.startedAt ?? now));
    let remaining = Math.max(expected - el, Math.min(2000, expected * 0.15)); // jamais « 0 » tant que la source n'a pas répondu
    const p = s.progress ?? {};
    if (p.detailsTotal > 0 && p.detailsDone > 0) remaining = Math.max(500, (el / p.detailsDone) * (p.detailsTotal - p.detailsDone)); // rythme réel des fiches
    collectRemaining = Math.max(collectRemaining, remaining);
  }
  if (job.stage === 'collect' && total === 0) collectRemaining = 8000; // sources pas encore démarrées
  const inCollect = job.stage === 'collect';
  let remaining;
  if (inCollect) {
    const perOffer = median(timing.scorePerOffer ?? []) ?? 10;
    remaining = collectRemaining + INGEST_MS + perOffer * 30; // tri local : quelques dizaines d'offres en moyenne
  } else if (job.stage === 'score') {
    const sc = job.scoring;
    const stageEl = Math.max(0, now - (job.stageStartedAt ?? now));
    remaining = sc?.total > 0 && sc.done > 0 ? (stageEl / sc.done) * (sc.total - sc.done) : 1500;
  } else remaining = 0;
  const fraction = job.state === 'running' ? Math.min(0.97, elapsed / Math.max(1, elapsed + remaining)) : 1;
  return { fraction, remainingMs: job.state === 'running' ? remaining : 0, known, stage: job.stage, done, total, elapsedMs: elapsed };
}

/** « environ 1 min 20 s » (arrondi à 5 s) ; « quelques secondes » quand c'est presque fini. */
export function humanRemaining(ms) {
  if (ms == null) return null;
  if (ms < 6000) return 'quelques secondes';
  const s = Math.round(ms / 5000) * 5;
  return s < 60 ? `environ ${s} s` : `environ ${Math.floor(s / 60)} min${s % 60 ? ` ${String(s % 60).padStart(2, '0')} s` : ''}`;
}
