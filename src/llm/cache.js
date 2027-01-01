import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Cache des réponses IA : une même demande (tâche + consigne + contenu + schéma) ne rappelle JAMAIS un moteur.
 * Fichiers JSON dans data/ai-cache/ (hors Git), purgés après `ttlDays`. Indépendant du moteur : changer de moteur réutilise les réponses.
 * Rien d'autre que la réponse validée n'est stocké.
 */
export function cacheKey({ task, system, parts, schemaJson }) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ v: 1, task, system, schemaJson }));
  for (const p of parts) {
    if (p.type === 'text') h.update(`\u0000t:${p.text}`);
    else if (p.type === 'file') {
      try {
        h.update(`\u0000f:${crypto.createHash('sha256').update(fs.readFileSync(p.path)).digest('hex')}`);
      } catch {
        h.update(`\u0000f:${p.path}`);
      }
    }
  }
  return h.digest('hex');
}

export function createAiCache({ dir = null, ttlDays = 30, now = () => Date.now() } = {}) {
  const mem = new Map();
  const ttl = ttlDays * 86400_000;
  const fileOf = (key) => path.join(dir, `${key}.json`);
  return {
    get dir() {
      return dir;
    },
    get(key) {
      const m = mem.get(key);
      if (m && now() - m.at < ttl) return m;
      if (!dir) return null;
      try {
        const e = JSON.parse(fs.readFileSync(fileOf(key), 'utf8'));
        if (now() - e.at < ttl) {
          mem.set(key, e);
          return e;
        }
        fs.rmSync(fileOf(key), { force: true });
      } catch {
        /* absent ou illisible */
      }
      return null;
    },
    set(key, data, engine) {
      const e = { at: now(), engine, data };
      mem.set(key, e);
      if (!dir) return;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(fileOf(key), JSON.stringify(e), { mode: 0o600 });
      } catch {
        /* le cache est facultatif */
      }
    },
    /** Supprime toutes les réponses mémorisées. @returns {number} nombre de fichiers supprimés */
    clear() {
      mem.clear();
      if (!dir || !fs.existsSync(dir)) return 0;
      let n = 0;
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) (fs.rmSync(path.join(dir, f), { force: true }), n++);
      return n;
    },
    /** Supprime les entrées périmées. */
    prune() {
      if (!dir || !fs.existsSync(dir)) return 0;
      let n = 0;
      for (const f of fs.readdirSync(dir)) {
        try {
          const e = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (now() - e.at >= ttl) (fs.rmSync(path.join(dir, f), { force: true }), n++);
        } catch {
          fs.rmSync(path.join(dir, f), { force: true });
        }
      }
      return n;
    },
    count() {
      return dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length : mem.size;
    },
  };
}
