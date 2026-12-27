import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Détection des moteurs IA SANS bloquer : le résultat est mémorisé (10 minutes) ; tant qu'il n'est pas connu, l'état est
 * « checking » (les pages affichent « vérification en cours » au lieu de se figer). Une valeur périmée est resservie pendant
 * que la nouvelle se calcule. Utilisé par le serveur web (option `asyncDetect` de createLlm) ; le terminal et les scripts
 * gardent la détection synchrone d'origine.
 */
export const DETECT_TTL_MS = 24 * 3600_000; // une détection par jour au plus (invalidée par « Actualiser » / connexion / installation)
const cache = new Map();
let persistFile = null;
const pending = new Map();
const CHECKING = { state: 'checking', reason: 'vérification en cours…' };

/** Cache sur disque : au prochain lancement, aucune détection n'est refaite tant qu'elle a moins de 24 h. */
export function configureDetectCache(file) {
  persistFile = file;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [k, v] of Object.entries(saved)) if (v?.value?.state && v.value.state !== 'checking' && !cache.has(k)) cache.set(k, v);
  } catch { /* pas de cache */ }
}
const persist = () => {
  if (!persistFile) return;
  try {
    fs.mkdirSync(path.dirname(persistFile), { recursive: true });
    fs.writeFileSync(persistFile, JSON.stringify(Object.fromEntries(cache)));
  } catch { /* facultatif */ }
};

const keyOf = (kind, opts) => `${kind}|${JSON.stringify({ bin: opts.bin, host: opts.host, model: opts.model, allowRemote: opts.allowRemote, python: opts.python })}`;

export function asyncDetector(kind, opts0 = {}) {
  return (opts = opts0) => {
    const clean = { bin: opts.bin, host: opts.host, model: opts.model, allowRemote: opts.allowRemote, python: opts.python };
    for (const k of Object.keys(clean)) if (clean[k] === undefined) delete clean[k];
    const key = keyOf(kind, clean);
    const hit = cache.get(key);
    const fresh = hit && Date.now() - hit.at < DETECT_TTL_MS;
    if (!fresh && !pending.has(key)) {
      const done = (value) => {
        cache.set(key, { value, at: Date.now() });
        pending.delete(key);
        persist();
      };
      try {
        const w = new Worker(new URL('./detect-worker.js', import.meta.url), { workerData: { kind, opts: clean } });
        pending.set(key, w);
        w.once('message', done);
        w.once('error', (e) => done({ state: 'missing', reason: `détection impossible : ${e.message}` }));
        w.unref?.();
      } catch (e) {
        done({ state: 'missing', reason: `détection impossible : ${e.message}` });
      }
    }
    return hit ? hit.value : CHECKING;
  };
}

/** Moteurs encore en cours de détection (pour rafraîchir l'affichage). */
export const detectionsPending = () => pending.size > 0;
export const resetAsyncDetection = ({ disk = true } = {}) => {
  cache.clear();
  if (disk && persistFile) fs.rmSync(persistFile, { force: true });
};

/** Attend la fin des détections en cours (au plus `timeoutMs`) : utilisé avant une recherche pour ne pas écarter une source encore « en vérification ». */
export async function settleDetections(timeoutMs = 30_000) {
  const t0 = Date.now();
  while (pending.size > 0 && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
}
