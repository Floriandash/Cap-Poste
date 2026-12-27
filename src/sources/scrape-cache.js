import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Cache disque des RÉSULTATS ANALYSÉS des pages publiques (liste et fiche), pas du HTML brut : petit, rapide à relire.
 * Une même page relue dans la journée ne redemande rien au site. Toute erreur de cache est ignorée (on relit alors la page).
 * `dir` absent → cache mémoire seulement (durée du processus).
 */
export function createScrapeCache({ dir, ttlMs = 6 * 3600_000, now = () => Date.now() } = {}) {
  const mem = new Map();
  const file = (key) => path.join(dir, `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
  return {
    get(key, ttl = ttlMs) {
      const hit = mem.get(key);
      if (hit && now() - hit.at < ttl) return hit.value;
      if (!dir) return undefined;
      try {
        const j = JSON.parse(fs.readFileSync(file(key), 'utf8'));
        if (now() - j.at < ttl) {
          mem.set(key, j);
          return j.value;
        }
      } catch {
        /* absent ou illisible : on relit le site */
      }
      return undefined;
    },
    set(key, value) {
      const entry = { at: now(), value };
      mem.set(key, entry);
      if (!dir) return;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file(key), JSON.stringify(entry));
      } catch {
        /* cache non écrit : sans gravité */
      }
    },
  };
}
