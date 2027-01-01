import { nb } from './util/accord.js';
import fs from 'node:fs';
import path from 'node:path';
import { canUse } from './llm/util.js';
import { createPoliteReader } from './sources/scrape.js';
import { parseListPage as parseCsp, LIST_URL as CSP_URL } from './sources/service-public.js';
import { parseListPage as parseEt, LIST_URL as ET_URL } from './sources/emploi-territorial.js';
import { FT_ENDPOINTS } from './sources/francetravail.js';
import { sourceLabel } from './sources/labels.js';

/**
 * CONTRÔLE DE SANTÉ, léger et sans effet de bord sur vos données :
 *  - IA : état local des moteurs (aucun appel de modèle, donc aucun coût) ;
 *  - agrégateurs publics : UNE page de liste (2 requêtes avec robots.txt) → « connexion » (la page répond) ET « résultats »
 *    (la page contient bien des offres, avec leur date) sont deux constats distincts ;
 *  - France Travail : obtention d'un jeton seulement (la connexion est prouvée ; les résultats ne sont pas vérifiés ici) ;
 *  - autres sources : réglage local seulement.
 * Le résultat est conservé dans `state.health` pour l'affichage ; rien d'autre n'est écrit.
 */
export const HEALTH_MIN_GAP_MS = 10 * 60_000; // jamais deux contrôles à moins de 10 minutes d'intervalle (hors demande explicite)

const level = (connection, results) => (connection === 'error' ? 'error' : results === 'empty' ? 'warn' : connection === 'ok' && results === 'ok' ? 'ok' : 'info');

export function checkAi(ctx) {
  const llm = ctx.llm;
  // détection des moteurs encore en cours (serveur web) : on ne conclut pas, on ne bloque pas
  if (Object.values(llm?.engines ?? {}).some((e) => e?.detection?.state === 'checking')) {
    return { id: 'ai', label: 'Connexion IA', connection: 'unknown', results: 'unknown', level: 'info', detail: 'vérification des moteurs en cours — résultat au prochain contrôle' };
  }
  const ready = ['score', 'draft'].some((t) => canUse(llm, t));
  return {
    id: 'ai',
    label: 'Connexion IA',
    connection: ready ? 'ok' : 'error',
    results: 'unknown',
    level: ready ? 'ok' : 'warn',
    detail: ready ? `moteur disponible (${llm?.mode ?? 'actif'}) — état local, aucun appel de modèle` : 'aucun moteur IA disponible : l’application utilise ses heuristiques locales (Connexion IA pour réparer)',
  };
}

async function probeList({ id, url, parse, fetchImpl }) {
  const label = sourceLabel(id);
  const reader = createPoliteReader({ fetchImpl, concurrency: 1 });
  try {
    const { offers, total } = parse(await reader.get(url));
    if (!offers.length) return { id, label, connection: 'ok', results: 'empty', level: 'warn', detail: 'le site répond mais la page ne contient aucune offre lisible (mise en page modifiée ou liste vide)' };
    const newest = offers.map((o) => o.publishedAt).filter(Boolean).sort().at(-1) ?? null;
    return { id, label, connection: 'ok', results: 'ok', level: 'ok', detail: nb`${offers.length} offre(s) lisible(s)${total ? ` sur ${total}` : ''}${newest ? `, la plus récente du ${newest}` : ''}` };
  } catch (e) {
    return { id, label, connection: 'error', results: 'unknown', level: 'error', detail: e.message };
  }
}

async function probeFranceTravail(ctx, fetchImpl) {
  const c = ctx.config.ft ?? {};
  const label = sourceLabel('francetravail');
  if (!c.clientId || !c.clientSecret) return { id: 'francetravail', label, connection: 'skipped', results: 'unknown', level: 'info', detail: 'sans identifiants : les offres sont lues sur le site public' };
  try {
    let res = null;
    let body = {};
    for (const scope of ['api_offresdemploiv2 o2dsoffre', 'api_offresdemploiv2']) { // mêmes essais que la vraie recherche
      res = await fetchImpl(FT_ENDPOINTS.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, scope }),
      });
      body = await res.json().catch(() => ({}));
      if (res.ok || body.error !== 'invalid_scope') break;
    }
    const ok = res.ok && Boolean(body.access_token);
    return ok
      ? { id: 'francetravail', label, connection: 'ok', results: 'unknown', level: 'info', detail: 'jeton obtenu : connexion valable (les résultats ne sont vérifiés que lors d’une vraie recherche)' }
      : { id: 'francetravail', label, connection: 'error', results: 'unknown', level: 'error', detail: `jeton refusé (HTTP ${res.status}) : vérifiez FT_CLIENT_ID / FT_CLIENT_SECRET` };
  } catch (e) {
    return { id: 'francetravail', label, connection: 'error', results: 'unknown', level: 'error', detail: `réseau injoignable (${e.cause?.code ?? e.message})` };
  }
}

/** Contrôle complet. `fetchImpl` est remplaçable (tests : réponses simulées). */
export async function runHealthCheck(ctx, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const src = ctx.config.search?.sources ?? {};
  const items = [checkAi(ctx)];
  if (src.francetravail?.enabled !== false) items.push(await probeFranceTravail(ctx, fetchImpl));
  if (src.servicepublic?.enabled) items.push(await probeList({ id: 'servicepublic', url: CSP_URL, parse: parseCsp, fetchImpl }));
  if (src.emploiterritorial?.enabled) items.push(await probeList({ id: 'emploiterritorial', url: ET_URL, parse: parseEt, fetchImpl }));
  for (const i of items) i.level ??= level(i.connection, i.results);
  const result = { checkedAt: now().toISOString(), items, worst: items.some((i) => i.level === 'error') ? 'error' : items.some((i) => i.level === 'warn') ? 'warn' : 'ok' };
  try {
    ctx.db.prepare("INSERT INTO state (key, value) VALUES ('health', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(result));
  } catch { /* conservation facultative */ }
  return result;
}

export function lastHealth(ctx) {
  try {
    const v = ctx.db.prepare("SELECT value FROM state WHERE key = 'health'").get()?.value;
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

/** Réglage « contrôle automatique » : jamais (défaut), une fois par jour, ou à chaque démarrage. Stocké dans data/health-settings.json. */
export const HEALTH_MODES = [['never', 'Jamais au démarrage (par défaut) — uniquement à la demande'], ['daily', 'Une fois par jour'], ['startup', 'À chaque démarrage']];
const settingsFile = (dataDir) => path.join(dataDir, 'health-settings.json');
export function healthMode(dataDir) {
  try {
    const m = JSON.parse(fs.readFileSync(settingsFile(dataDir), 'utf8')).mode;
    return HEALTH_MODES.some(([k]) => k === m) ? m : 'never';
  } catch {
    return 'never';
  }
}
export function saveHealthMode(dataDir, mode) {
  if (!HEALTH_MODES.some(([k]) => k === mode)) throw new Error('Choix inconnu.');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(settingsFile(dataDir), JSON.stringify({ mode }));
  return mode;
}

/**
 * Contrôle de fond selon le réglage : « never » = aucun contrôle ni requête au lancement (bouton « Vérifier maintenant » seulement) ;
 * « daily » = au lancement si le dernier a plus de 24 h, puis toutes les 24 h ; « startup » = un contrôle après chaque démarrage.
 * Sauté pendant une recherche (`busy()`), jamais deux à la fois, jamais plus d'un toutes les 10 minutes (hors demande explicite).
 */
export function startHealthWatch(ctx, { check = runHealthCheck, busy = () => false, firstDelayMs = 20_000, dayMs = 24 * 3600_000, minGapMs = HEALTH_MIN_GAP_MS, mode = null, deps, now = () => Date.now() } = {}) {
  let running = false;
  let lastAt = 0;
  let first = null;
  let every = null;
  const currentMode = () => mode ?? healthMode(ctx.config.dataDir);
  const run = async ({ force = false } = {}) => {
    if (running || (!force && (busy() || now() - lastAt < minGapMs))) return null;
    running = true;
    try {
      const r = await check(ctx, deps);
      lastAt = now();
      return r;
    } catch (e) {
      ctx.logger?.log({ source: 'health', action: 'health.check', result: 'échec du contrôle', error: e });
      return null;
    } finally {
      running = false;
    }
  };
  const stale = () => {
    const h = lastHealth(ctx);
    return !h?.checkedAt || now() - new Date(h.checkedAt).getTime() > dayMs;
  };
  const stop = () => { clearTimeout(first); clearInterval(every); first = null; every = null; };
  const apply = () => {
    stop();
    const m = currentMode();
    if (m === 'never') return m;
    if (m === 'startup' || stale()) first = setTimeout(run, firstDelayMs);
    if (m === 'daily') every = setInterval(() => { if (stale()) run(); }, Math.min(dayMs, 3600_000));
    first?.unref?.();
    every?.unref?.();
    return m;
  };
  apply();
  return { runNow: () => run({ force: true }), reload: apply, stop };
}
